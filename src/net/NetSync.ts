import { forwardFromYaw, type KartPose, type KartState } from '../sim/KartSim.ts';
import {
  addVec3,
  queryClosestTrackPoint,
  scaleVec3,
  type TrackData,
} from '../sim/TrackMath.ts';
import { RACER_BY_ID } from '../config/raceConfig.ts';
import type {
  HitEventMsg,
  KartPoseMsg,
  MatchSlotAssignment,
} from './Protocol.ts';

export const NET_SEND_INTERVAL_MS = 50; // 20 Hz
export const REMOTE_INTERP_DELAY_MS = 90; // ~80-100ms interpolation buffer
export const SNAP_TELEPORT_DISTANCE = 8.0;

interface BufferedPose {
  readonly rxMs: number;
  readonly msg: KartPoseMsg;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function wrapAngle(rad: number): number {
  let a = (rad + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

function lerpAngle(a: number, b: number, t: number): number {
  return wrapAngle(a + wrapAngle(b - a) * t);
}

export function poseFromMsg(msg: KartPoseMsg): KartPose {
  return {
    position: { x: msg.x, y: msg.y, z: msg.z },
    yaw: msg.yaw,
    visualSlipYaw: msg.visualSlipYaw,
    pitch: msg.pitch,
    roll: msg.roll,
    hopOffset: msg.hopOffset,
  };
}

export function serializeKartPose(
  slot: number,
  seq: number,
  kart: Readonly<KartState>,
  lap: number,
  nextCp: number,
): KartPoseMsg {
  return {
    slot,
    seq,
    x: Number(kart.pose.position.x.toFixed(3)),
    y: Number(kart.pose.position.y.toFixed(3)),
    z: Number(kart.pose.position.z.toFixed(3)),
    yaw: Number(kart.pose.yaw.toFixed(4)),
    visualSlipYaw: Number(kart.pose.visualSlipYaw.toFixed(4)),
    pitch: Number(kart.pose.pitch.toFixed(4)),
    roll: Number(kart.pose.roll.toFixed(4)),
    hopOffset: Number(kart.pose.hopOffset.toFixed(3)),
    speed: Number(kart.speed.toFixed(2)),
    steer: Number(kart.steerVisual.toFixed(3)),
    driftTier: kart.driftTier,
    isDrifting: kart.isDrifting,
    boostTimer: Number(kart.boostTimer.toFixed(2)),
    dashTimer: Number(kart.dashTimer.toFixed(2)),
    shieldTimer: Number(kart.shieldTimer.toFixed(2)),
    spinoutTimer: Number(kart.spinoutTimer.toFixed(2)),
    knockbackTimer: Number(kart.knockbackTimer.toFixed(2)),
    spinoutVisualAngle: Number(kart.spinoutVisualAngle.toFixed(3)),
    t: Number(kart.trackQuery.t.toFixed(5)),
    lap,
    nextCp,
  };
}

export function applyHitEventToKart(
  kart: KartState,
  hit: Readonly<HitEventMsg>,
  track?: TrackData,
): void {
  if (hit.kind === 'blink_approved') {
    if (
      hit.warpX !== undefined &&
      hit.warpY !== undefined &&
      hit.warpZ !== undefined
    ) {
      const nextYaw = hit.warpYaw ?? kart.pose.yaw;
      kart.pose = {
        position: { x: hit.warpX, y: hit.warpY, z: hit.warpZ },
        yaw: nextYaw,
        visualSlipYaw: 0,
        pitch: kart.pose.pitch,
        roll: kart.pose.roll,
        hopOffset: 0,
      };
      kart.prevPose = {
        position: { x: hit.warpX, y: hit.warpY, z: hit.warpZ },
        yaw: nextYaw,
        visualSlipYaw: 0,
        pitch: kart.pose.pitch,
        roll: kart.pose.roll,
        hopOffset: 0,
      };
      kart.hopVelY = 0;
      kart.wrongWayDist = 0;
      kart.isWrongWay = false;
      if (track) {
        kart.trackQuery = queryClosestTrackPoint(track, kart.pose.position);
        kart.lastValidT = kart.trackQuery.t;
      }
    }
    kart.phaseTimer = Math.max(kart.phaseTimer, 0.45);
    kart.boostTimer = Math.max(kart.boostTimer, 0.6);
    kart.boostBonusSpeed = Math.max(kart.boostBonusSpeed, 8.0);
    if (kart.dashTimer <= 0) {
      kart.boostColorTier = 'orange';
    }
    kart.skillCooldown = hit.cooldownSeconds;
    const minSurgeSpeed = 38 + 8.0;
    if (kart.speed < minSurgeSpeed) {
      kart.speed = minSurgeSpeed;
    }
    const fwd = forwardFromYaw(kart.pose.yaw);
    kart.velocity = scaleVec3(fwd, kart.speed);
    return;
  }

  if (hit.kind === 'dash_approved') {
    kart.dashTimer = 1.6;
    kart.dashBonusSpeed = 20;
    kart.boostColorTier = 'dash';
    kart.skillCooldown = hit.cooldownSeconds;
    const minSurgeSpeed = 38 + 20 * 0.7;
    if (kart.speed < minSurgeSpeed) {
      kart.speed = minSurgeSpeed;
      const fwd = forwardFromYaw(kart.pose.yaw);
      kart.velocity = scaleVec3(fwd, minSurgeSpeed);
    }
    return;
  }

  if (hit.kind === 'shield_block') {
    kart.shieldTimer = 0;
    return;
  }

  if (hit.kind === 'energy_pad') {
    kart.skillCooldown = Math.max(0, hit.cooldownSeconds);
    return;
  }

  if (hit.kind === 'orb_hit' || hit.kind === 'mine_hit') {
    kart.spinoutTimer = Math.max(kart.spinoutTimer, hit.spinoutDuration);
    kart.speed *= hit.speedFactor;
    kart.velocity = scaleVec3(kart.velocity, hit.speedFactor);
    if (hit.impulseX !== 0 || hit.impulseZ !== 0) {
      kart.velocity = addVec3(kart.velocity, {
        x: hit.impulseX,
        y: 0,
        z: hit.impulseZ,
      });
    }
    kart.isDrifting = false;
    kart.driftDir = 0;
    kart.driftCharge = 0;
    kart.driftTier = 0;
    return;
  }

  if (hit.kind === 'knockback') {
    kart.speed *= hit.speedFactor;
    kart.velocity = addVec3(scaleVec3(kart.velocity, hit.speedFactor), {
      x: hit.impulseX,
      y: 0,
      z: hit.impulseZ,
    });
    kart.knockbackTimer = Math.max(kart.knockbackTimer, 0.42);
    kart.hopVelY = Math.max(kart.hopVelY, hit.hopVel);
    kart.isDrifting = false;
    kart.driftDir = 0;
    kart.driftCharge = 0;
    kart.driftTier = 0;
  }
}

export function reassignDisconnectedSlotToBot(
  slots: MatchSlotAssignment[],
  leftUserId: string,
  racerNames: readonly string[],
): number {
  const idx = slots.findIndex((s) => s.userId === leftUserId);
  if (idx === -1) return -1;
  const profileName = RACER_BY_ID[slots[idx].racerId]?.name;
  slots[idx] = {
    ...slots[idx],
    userId: null,
    isBot: true,
    displayName: `${profileName ?? racerNames[slots[idx].slot] ?? 'Racer'} (Bot)`,
  };
  return slots[idx].slot;
}

export class RemotePoseBuffer {
  private readonly samples: BufferedPose[] = [];
  private lastSeq = -1;
  private latestMsg: KartPoseMsg | null = null;
  private lastSampledPos = { x: 0, y: 0, z: 0 };
  private hasPos = false;

  public push(msg: KartPoseMsg, rxMs: number): void {
    if (msg.seq <= this.lastSeq && this.lastSeq - msg.seq < 1000) {
      return;
    }
    this.lastSeq = msg.seq;
    this.latestMsg = msg;
    this.samples.push({ rxMs, msg });
    if (this.samples.length > 16) {
      this.samples.shift();
    }
  }

  public clear(): void {
    this.samples.length = 0;
    this.lastSeq = -1;
    this.latestMsg = null;
    this.hasPos = false;
  }

  public getLatest(): KartPoseMsg | null {
    return this.latestMsg;
  }

  public sample(nowMs: number): { pose: KartPose; meta: KartPoseMsg } | null {
    const len = this.samples.length;
    if (len === 0) return null;

    if (len === 1) {
      const m = this.samples[0].msg;
      this.lastSampledPos = { x: m.x, y: m.y, z: m.z };
      this.hasPos = true;
      return { pose: poseFromMsg(m), meta: m };
    }

    const renderTime = nowMs - REMOTE_INTERP_DELAY_MS;
    const first = this.samples[0];
    const last = this.samples[len - 1];

    if (renderTime <= first.rxMs) {
      return { pose: poseFromMsg(first.msg), meta: first.msg };
    }

    if (renderTime >= last.rxMs) {
      // Gently hold/extrapolate up to 100ms past last snapshot
      const extraSec = Math.min(0.1, Math.max(0, (renderTime - last.rxMs) / 1000));
      const m = last.msg;
      const fwd = forwardFromYaw(m.yaw);
      const pose: KartPose = {
        position: {
          x: m.x + fwd.x * m.speed * extraSec,
          y: m.y,
          z: m.z + fwd.z * m.speed * extraSec,
        },
        yaw: m.yaw,
        visualSlipYaw: m.visualSlipYaw,
        pitch: m.pitch,
        roll: m.roll,
        hopOffset: m.hopOffset,
      };
      // Snap safety if extrapolated or jumped >8m
      if (this.hasPos) {
        const jumpDist = Math.hypot(
          pose.position.x - this.lastSampledPos.x,
          pose.position.z - this.lastSampledPos.z,
        );
        if (jumpDist > SNAP_TELEPORT_DISTANCE) {
          pose.position = { x: m.x, y: m.y, z: m.z };
        }
      }
      this.lastSampledPos = { ...pose.position };
      this.hasPos = true;
      return { pose, meta: m };
    }

    // Find bracketing pair [a, b]
    let a = first;
    let b = last;
    for (let i = 0; i < len - 1; i++) {
      if (this.samples[i].rxMs <= renderTime && this.samples[i + 1].rxMs >= renderTime) {
        a = this.samples[i];
        b = this.samples[i + 1];
        break;
      }
    }

    const span = b.rxMs - a.rxMs;
    const alpha = span > 1 ? Math.max(0, Math.min(1, (renderTime - a.rxMs) / span)) : 1;

    const segDist = Math.hypot(b.msg.x - a.msg.x, b.msg.z - a.msg.z);
    // >8m teleport snap recovery
    if (segDist > SNAP_TELEPORT_DISTANCE) {
      const snapped = poseFromMsg(b.msg);
      this.lastSampledPos = { ...snapped.position };
      this.hasPos = true;
      return { pose: snapped, meta: b.msg };
    }

    const pose: KartPose = {
      position: {
        x: lerp(a.msg.x, b.msg.x, alpha),
        y: lerp(a.msg.y, b.msg.y, alpha),
        z: lerp(a.msg.z, b.msg.z, alpha),
      },
      yaw: lerpAngle(a.msg.yaw, b.msg.yaw, alpha),
      visualSlipYaw: lerp(a.msg.visualSlipYaw, b.msg.visualSlipYaw, alpha),
      pitch: lerp(a.msg.pitch, b.msg.pitch, alpha),
      roll: lerp(a.msg.roll, b.msg.roll, alpha),
      hopOffset: lerp(a.msg.hopOffset, b.msg.hopOffset, alpha),
    };
    this.lastSampledPos = { ...pose.position };
    this.hasPos = true;
    return { pose, meta: b.msg };
  }
}

export class NetSync {
  private readonly buffers = new Map<number, RemotePoseBuffer>();
  private lastSendMs = -Infinity;
  private localSeq = 0;

  public shouldSendLocalPose(nowMs: number): boolean {
    if (nowMs - this.lastSendMs >= NET_SEND_INTERVAL_MS) {
      this.lastSendMs = nowMs;
      return true;
    }
    return false;
  }

  public nextLocalSeq(): number {
    this.localSeq += 1;
    return this.localSeq;
  }

  public pushRemotePose(msg: KartPoseMsg, rxMs: number): void {
    let buf = this.buffers.get(msg.slot);
    if (!buf) {
      buf = new RemotePoseBuffer();
      this.buffers.set(msg.slot, buf);
    }
    buf.push(msg, rxMs);
  }

  public getLatestPose(slot: number): KartPoseMsg | null {
    return this.buffers.get(slot)?.getLatest() ?? null;
  }

  public sampleRemotePose(
    slot: number,
    nowMs: number,
  ): { pose: KartPose; meta: KartPoseMsg } | null {
    return this.buffers.get(slot)?.sample(nowMs) ?? null;
  }

  public clearSlot(slot: number): void {
    this.buffers.get(slot)?.clear();
  }

  public reset(): void {
    this.buffers.clear();
    this.lastSendMs = -Infinity;
    this.localSeq = 0;
  }
}

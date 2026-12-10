import type { LineupTuple } from '../config/raceConfig.ts';
import { SKILL_BY_RACER_ID } from '../config/skills.ts';
import { DEFAULT_VEHICLE_TUNING } from '../config/vehicleTuning.ts';
import {
  forwardFromYaw,
  rightFromYaw,
  stepKart,
  yawFromForwardXZ,
  type KartInputFrame,
  type KartState,
} from './KartSim.ts';
import {
  resetRace,
  resolveKartCollisions,
  updateRankings,
  type RaceState,
  type RacerEntry,
} from './RaceSim.ts';
import {
  stepSkills,
  tryActivateSkill,
  type SkillEvent,
  type SkillWorldState,
} from './SkillSystem.ts';
import {
  addVec3,
  dotVec3,
  getTrackPointAtDistance,
  getTrackPointAtT,
  queryClosestTrackPoint,
  scaleVec3,
  subVec3,
  type TrackData,
  type Vec3,
} from './TrackMath.ts';

export interface ChaosRacerBrain {
  readonly racerId: string;
  driftTimer: number;
  driftCooldown: number;
  driftSide: -1 | 1;
  driftTargetDuration: number;
  hopCooldown: number;
  nudgeTimer: number;
  nudgeCooldown: number;
  weavePhase: number;
  skillLockout: number;
}

export interface ChaosShowcaseState {
  rngState: number;
  elapsed: number;
  packCenterS: number;
  packCenterPos: Vec3;
  packForward: Vec3;
  focusEventPos: Vec3 | null;
  focusEventTimer: number;
  readonly brains: readonly ChaosRacerBrain[];
}

function nextRand(state: ChaosShowcaseState): number {
  let t = (state.rngState += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrappedSignedDelta(fromS: number, toS: number, totalLength: number): number {
  let d = (toS - fromS) % totalLength;
  if (d > totalLength * 0.5) d -= totalLength;
  if (d < -totalLength * 0.5) d += totalLength;
  return d;
}

function forwardDistance(fromS: number, toS: number, totalLength: number): number {
  let d = toS - fromS;
  if (d < 0) d += totalLength;
  return d;
}

function placePackOnSunsetSector(raceState: RaceState): void {
  const track = raceState.track;
  // Place all 4 or 5 karts rolling into the sunlit grandstand / start-gantry straight (t ~ 0.90)
  const baseTs = [0.922, 0.913, 0.904, 0.895, 0.886];
  const latOffsets = [-3.0, 2.8, -1.6, 3.2, 0.2];

  for (let i = 0; i < raceState.racers.length; i++) {
    const r = raceState.racers[i];
    r.isBot = true;
    r.isRemoteHuman = false;
    r.remoteUserId = null;
    r.finished = false;
    r.finishTime = null;

    const t = baseTs[i % baseTs.length];
    const lat = latOffsets[i % latOffsets.length];
    const sample = getTrackPointAtT(track, t);
    const pos = addVec3(sample.position, scaleVec3(sample.right, lat));
    const yaw = yawFromForwardXZ(sample.tangent);
    const pitch = Math.asin(clamp(sample.tangent.y, -0.5, 0.5));
    const initialSpeed = 28 - i * 0.5;

    r.kart.pose = {
      position: { x: pos.x, y: pos.y, z: pos.z },
      yaw,
      visualSlipYaw: 0,
      pitch,
      roll: sample.bank,
      hopOffset: 0,
    };
    r.kart.prevPose = {
      ...r.kart.pose,
      position: { ...r.kart.pose.position },
    };
    r.kart.speed = initialSpeed;
    r.kart.velocity = scaleVec3(forwardFromYaw(yaw), initialSpeed);
    r.kart.trackQuery = queryClosestTrackPoint(track, r.kart.pose.position, t);
    r.kart.isOffRoad = false;
    r.kart.skillCooldown = 0.7 + i * 0.65;
    r.lastCheckpointPos = { ...r.kart.pose.position };
  }
}

export function createChaosShowcaseState(
  raceState: RaceState,
  seed = 1337,
  lineup?: LineupTuple,
): ChaosShowcaseState {
  resetRace(raceState, 0, raceState.track, lineup);
  raceState.phase = 'racing';
  raceState.countdownTimer = 0;
  raceState.goBannerTimer = 0;
  placePackOnSunsetSector(raceState);
  updateRankings(raceState);

  const brains: ChaosRacerBrain[] = raceState.racers.map((r, idx) => ({
    racerId: r.profile.id,
    driftTimer: 0,
    driftCooldown: 0.5 + idx * 0.45,
    driftSide: idx % 2 === 0 ? 1 : -1,
    driftTargetDuration: 1.4,
    hopCooldown: 1.1 + idx * 0.4,
    nudgeTimer: 0,
    nudgeCooldown: 1.6 + idx * 0.5,
    weavePhase: idx * 1.57,
    skillLockout: 0.6 + idx * 0.5,
  }));

  const state: ChaosShowcaseState = {
    rngState: seed >>> 0,
    elapsed: 0,
    packCenterS: raceState.racers[0]?.kart.trackQuery.s ?? 0,
    packCenterPos: { ...(raceState.racers[0]?.kart.pose.position ?? { x: 0, y: 0, z: 0 }) },
    packForward: { x: 0, y: 0, z: -1 },
    focusEventPos: null,
    focusEventTimer: 0,
    brains,
  };
  updatePackMetrics(state, raceState);
  return state;
}

function updatePackMetrics(
  chaos: ChaosShowcaseState,
  raceState: Readonly<RaceState>,
): void {
  const totalLen = Math.max(1, raceState.track.totalLength);
  let sinSum = 0;
  let cosSum = 0;
  let px = 0;
  let py = 0;
  let pz = 0;
  let fx = 0;
  let fz = 0;

  for (const r of raceState.racers) {
    const theta = (r.kart.trackQuery.s / totalLen) * Math.PI * 2;
    sinSum += Math.sin(theta);
    cosSum += Math.cos(theta);
    px += r.kart.pose.position.x;
    py += r.kart.pose.position.y;
    pz += r.kart.pose.position.z;
    const fwd = forwardFromYaw(r.kart.pose.yaw);
    fx += fwd.x;
    fz += fwd.z;
  }

  const count = Math.max(1, raceState.racers.length);
  let meanAngle = Math.atan2(sinSum, cosSum);
  if (meanAngle < 0) meanAngle += Math.PI * 2;
  chaos.packCenterS = (meanAngle / (Math.PI * 2)) * totalLen;
  chaos.packCenterPos = { x: px / count, y: py / count, z: pz / count };

  const fLen = Math.hypot(fx, fz);
  chaos.packForward = fLen > 1e-4 ? { x: fx / fLen, y: 0, z: fz / fLen } : { x: 0, y: 0, z: -1 };
}

function shouldChaosCastSkill(
  racer: RacerEntry,
  brain: ChaosRacerBrain,
  racers: readonly RacerEntry[],
  skillWorld: Readonly<SkillWorldState>,
  track: TrackData,
  packCenterS: number,
): boolean {
  if (brain.skillLockout > 0 || racer.kart.skillCooldown > 0 || racer.kart.spinoutTimer > 0) {
    return false;
  }
  const def = SKILL_BY_RACER_ID[racer.profile.id];
  if (!def) return false;

  const totalLen = track.totalLength;
  const myS = racer.kart.trackQuery.s;
  const relS = wrappedSignedDelta(packCenterS, myS, totalLen);

  if (def.id === 'turbo_dash') {
    // Only dash when inside or trailing the pack so Apex rockets THROUGH rivals, not 200m away
    return racer.kart.speed > 14 && relS <= 6.0;
  }

  if (def.id === 'homing_orb') {
    // Fire whenever a rival is within 75m ahead, or if pack is bunched
    for (const other of racers) {
      if (other.profile.id === racer.profile.id) continue;
      const dist = forwardDistance(myS, other.kart.trackQuery.s, totalLen);
      if (dist > 2 && dist < 75) return true;
    }
    return false;
  }

  if (def.id === 'shock_mine') {
    // Drop right in front of trailing pack members
    for (const other of racers) {
      if (other.profile.id === racer.profile.id) continue;
      const behindDist = forwardDistance(other.kart.trackQuery.s, myS, totalLen);
      if (behindDist > 2.0 && behindDist < 18.0) return true;
    }
    return false;
  }

  if (def.id === 'phase_blink') {
    for (const orb of skillWorld.orbs) {
      if (orb.targetId === racer.profile.id) return true;
    }
    for (const mine of skillWorld.mines) {
      if (mine.ownerId === racer.profile.id) continue;
      const ahead = forwardDistance(myS, mine.s, totalLen);
      if (ahead > 2 && ahead < 18) return true;
    }
    return racer.kart.speed > 14 && relS <= 5.0;
  }

  // Pulse Shield: pop whenever an orb is chasing or any rival is within 9.5m
  for (const orb of skillWorld.orbs) {
    if (orb.targetId === racer.profile.id) return true;
  }
  for (const other of racers) {
    if (other.profile.id === racer.profile.id) continue;
    const dx = other.kart.pose.position.x - racer.kart.pose.position.x;
    const dz = other.kart.pose.position.z - racer.kart.pose.position.z;
    if (dx * dx + dz * dz < 9.5 * 9.5) return true;
  }
  return false;
}

function computeChaosInput(
  chaos: ChaosShowcaseState,
  racer: RacerEntry,
  brain: ChaosRacerBrain,
  allKarts: readonly KartState[],
  track: TrackData,
  dt: number,
): KartInputFrame {
  const kart = racer.kart;
  const totalLen = track.totalLength;
  const currentS = kart.trackQuery.s;
  const relS = wrappedSignedDelta(chaos.packCenterS, currentS, totalLen);

  brain.weavePhase += dt * 1.45;
  brain.skillLockout = Math.max(0, brain.skillLockout - dt);

  // Playful lateral target: weaving around track center + occasional intentional bumper nudge
  let desiredLat = Math.sin(brain.weavePhase) * 4.4;

  if (brain.nudgeTimer > 0) {
    brain.nudgeTimer = Math.max(0, brain.nudgeTimer - dt);
    let nearestKart: KartState | null = null;
    let bestDistSq = 10 * 10;
    for (const other of allKarts) {
      if (other.id === kart.id) continue;
      const dx = other.pose.position.x - kart.pose.position.x;
      const dz = other.pose.position.z - kart.pose.position.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        nearestKart = other;
      }
    }
    if (nearestKart) {
      desiredLat = nearestKart.trackQuery.lateralOffset;
    }
  } else {
    brain.nudgeCooldown -= dt;
    if (brain.nudgeCooldown <= 0) {
      brain.nudgeCooldown = 2.0 + nextRand(chaos) * 2.4;
      brain.nudgeTimer = 0.65;
    }
  }

  // Wide drift bursts across Blue/Orange/Purple tiers, following the track safely
  let wantDrift = false;
  let wantHopOnly = false;

  if (brain.driftTimer > 0) {
    brain.driftTimer = Math.max(0, brain.driftTimer - dt);
    // Cancel drift cleanly if scraping a wall or slowed down so karts never stall
    if (kart.wallHitTimer > 0 || kart.speed < 13.5) {
      brain.driftTimer = 0;
      wantDrift = false;
    } else {
      wantDrift = true;
      desiredLat += brain.driftSide * 2.2;
    }
  } else {
    brain.driftCooldown -= dt;
    if (
      brain.driftCooldown <= 0 &&
      kart.speed > 19 &&
      kart.spinoutTimer <= 0 &&
      kart.wallHitTimer <= 0
    ) {
      const nearSample = getTrackPointAtDistance(track, currentS + 8);
      const farSample = getTrackPointAtDistance(track, currentS + 32);
      const turnCrossY =
        nearSample.tangent.x * farSample.tangent.z -
        nearSample.tangent.z * farSample.tangent.x;
      const turnDot =
        nearSample.tangent.x * farSample.tangent.x +
        nearSample.tangent.z * farSample.tangent.z;
      const signedCorner = Math.atan2(turnCrossY, turnDot);

      // Pick 0.8s (Blue), 1.85s (Orange), or 2.8s (Purple) drift durations
      const tierRoll = nextRand(chaos);
      brain.driftTargetDuration =
        tierRoll < 0.25 ? 0.85 : tierRoll < 0.6 ? 1.85 : 2.85;
      brain.driftTimer = brain.driftTargetDuration;
      brain.driftCooldown = 0.7 + nextRand(chaos) * 0.95;
      brain.driftSide =
        Math.abs(signedCorner) > 0.06
          ? signedCorner > 0
            ? -1
            : 1
          : nextRand(chaos) < 0.5
            ? -1
            : 1;
      wantDrift = true;
      desiredLat += brain.driftSide * 2.2;
    } else {
      // Random playful mini-hop while straight-ish
      brain.hopCooldown -= dt;
      if (brain.hopCooldown <= 0 && kart.pose.hopOffset <= 0.001 && kart.spinoutTimer <= 0) {
        brain.hopCooldown = 1.1 + nextRand(chaos) * 1.5;
        wantHopOnly = true;
      }
    }
  }

  const safeHalfWidth = kart.trackQuery.roadWidth * 0.5 - 2.6;
  desiredLat = clamp(desiredLat, -safeHalfWidth, safeHalfWidth);

  const lookAhead = 15 + Math.max(0, kart.speed) * 0.3;
  const targetSample = getTrackPointAtDistance(track, currentS + lookAhead);
  const targetPos = addVec3(
    targetSample.position,
    scaleVec3(targetSample.right, desiredLat),
  );

  const fwd = forwardFromYaw(kart.pose.yaw);
  const right = rightFromYaw(kart.pose.yaw);
  const toTarget = subVec3(targetPos, kart.pose.position);
  const localFwd = dotVec3(toTarget, fwd);
  const localRight = dotVec3(toTarget, right);
  const angleError = Math.atan2(localRight, Math.max(0.5, localFwd));

  // If drifting off-line (|angleError| too large), release drift immediately to straighten out
  if (wantDrift && kart.isDrifting && Math.abs(angleError) > 0.95) {
    wantDrift = false;
    brain.driftTimer = 0;
  }

  let steer = clamp(angleError * 2.2, -1, 1);
  if (wantDrift && !kart.isDrifting && Math.abs(steer) < 0.32) {
    steer = brain.driftSide * 0.55;
  } else if (kart.isDrifting && kart.driftDir !== 0) {
    // Actively steer/counter-steer inside drift so kart tracks the road centerline smoothly
    const desiredTurnRate = clamp(angleError * 2.1, -1.15, 1.15);
    const neededSteer =
      (desiredTurnRate - kart.driftDir * DEFAULT_VEHICLE_TUNING.driftBaseTurnRate) /
      DEFAULT_VEHICLE_TUNING.driftSteerModulation;
    steer = clamp(neededSteer, -1, 1);
  } else if (wantHopOnly) {
    steer = clamp(steer, -0.1, 0.1);
  }

  // Elastic rubber-banding throttle so the 4- or 5-kart pack stays tightly bunched
  let throttle = 0.9;
  if (relS > 3.5) {
    throttle = clamp(0.86 - (relS - 3.5) * 0.045, 0.42, 0.86);
  } else if (relS < -3.5) {
    throttle = 1.0;
  }

  return {
    throttle,
    brake: 0,
    steer,
    drift: wantDrift || wantHopOnly,
    skill: false,
  };
}

export function stepChaosShowcase(
  chaos: ChaosShowcaseState,
  raceState: RaceState,
  dt: number,
): readonly SkillEvent[] {
  chaos.elapsed += dt;
  if (chaos.focusEventTimer > 0) {
    chaos.focusEventTimer = Math.max(0, chaos.focusEventTimer - dt);
    if (chaos.focusEventTimer === 0) {
      chaos.focusEventPos = null;
    }
  }

  updatePackMetrics(chaos, raceState);

  const track = raceState.track;
  const totalLen = track.totalLength;
  const allKarts = raceState.racers.map((r) => r.kart);

  for (let i = 0; i < raceState.racers.length; i++) {
    const r = raceState.racers[i];
    const brain = chaos.brains[i];
    const input = computeChaosInput(chaos, r, brain, allKarts, track, dt);

    if (shouldChaosCastSkill(r, brain, raceState.racers, raceState.skillWorld, track, chaos.packCenterS)) {
      const fired = tryActivateSkill(
        raceState.skillWorld,
        r,
        raceState.racers,
        track,
        { ignoreStartLock: true },
      );
      if (fired) {
        // Shortened ~3.0s skill cooldowns for non-stop attract-mode chaos
        r.kart.skillCooldown = 2.5 + nextRand(chaos) * 0.9;
        brain.skillLockout = 0.4;
      }
    }

    stepKart(r.kart, input, track, dt, DEFAULT_VEHICLE_TUNING, false);

    // Keep spinouts snappy in attract mode so victims rejoin the pack quickly
    if (r.kart.spinoutTimer > 0.58) {
      r.kart.spinoutTimer = 0.58;
    }

    // Strong elastic rubber-banding so all 4 karts stay tightly bunched in frame
    const relS = wrappedSignedDelta(chaos.packCenterS, r.kart.trackQuery.s, totalLen);
    if (r.kart.spinoutTimer <= 0 && r.kart.knockbackTimer <= 0) {
      if (relS < -4.5) {
        const deficit = -relS - 4.5;
        const targetCatchupSpeed = Math.min(
          DEFAULT_VEHICLE_TUNING.maxSpeed + 22,
          DEFAULT_VEHICLE_TUNING.maxSpeed + deficit * 1.25,
        );
        if (r.kart.speed < targetCatchupSpeed) {
          const boostPull = Math.min(36, 16 + deficit * 1.8) * dt;
          const fwd = forwardFromYaw(r.kart.pose.yaw);
          r.kart.speed = Math.min(targetCatchupSpeed, r.kart.speed + boostPull);
          r.kart.velocity = addVec3(r.kart.velocity, scaleVec3(fwd, boostPull));
        }
      } else if (relS > 6.0) {
        const excess = relS - 6.0;
        const targetCruiseSpeed = Math.max(19, 33 - excess * 1.0);
        if (r.kart.speed > targetCruiseSpeed) {
          const bleed = Math.min(32, 10 + excess * 1.4) * dt;
          const newSpeed = Math.max(targetCruiseSpeed, r.kart.speed - bleed);
          const ratio = r.kart.speed > 0.1 ? newSpeed / r.kart.speed : 1;
          r.kart.speed = newSpeed;
          r.kart.velocity = scaleVec3(r.kart.velocity, ratio);
        }
        if (relS > 11 && r.kart.dashTimer > 0) {
          r.kart.dashTimer = Math.min(r.kart.dashTimer, 0.1);
        }
      }
    }
  }

  stepSkills(raceState.skillWorld, raceState.racers, track, dt);
  resolveKartCollisions(raceState.racers);
  updateRankings(raceState);

  // Keep raceState in endless active attract mode
  raceState.phase = 'racing';
  for (const r of raceState.racers) {
    r.finished = false;
    r.finishTime = null;
  }

  const events = raceState.skillWorld.events.splice(0, raceState.skillWorld.events.length);
  for (const ev of events) {
    if (
      ev.type === 'orb_hit' ||
      ev.type === 'mine_hit' ||
      ev.type === 'shield_activate' ||
      ev.type === 'shield_block' ||
      ev.type === 'dash'
    ) {
      chaos.focusEventPos = { ...ev.position };
      chaos.focusEventTimer = 1.35;
    }
  }
  return events;
}

export function getChaosCameraTarget(
  chaos: Readonly<ChaosShowcaseState>,
): {
  readonly packCenter: Vec3;
  readonly packForward: Vec3;
  readonly focusPos: Vec3 | null;
  readonly focusStrength: number;
} {
  return {
    packCenter: chaos.packCenterPos,
    packForward: chaos.packForward,
    focusPos: chaos.focusEventPos,
    focusStrength: chaos.focusEventPos ? Math.min(1, chaos.focusEventTimer / 1.35) : 0,
  };
}

import type { RacerProfile } from '../config/raceConfig.ts';
import {
  RACE_START_SKILL_LOCK_SECONDS,
  SKILL_BY_RACER_ID,
  SKILLS_BY_ID,
} from '../config/skills.ts';
import { DEFAULT_VEHICLE_TUNING } from '../config/vehicleTuning.ts';
import { forwardFromYaw, yawFromForwardXZ, type KartState } from './KartSim.ts';
import {
  addVec3,
  getTrackPointAtDistance,
  lengthSqVec3,
  queryClosestTrackPoint,
  scaleVec3,
  subVec3,
  type TrackData,
  type Vec3,
} from './TrackMath.ts';

export interface SkillRacerRef {
  readonly profile: RacerProfile;
  readonly kart: KartState;
  readonly rank: number;
  readonly finished: boolean;
}

export interface HomingOrbEntity {
  readonly id: number;
  readonly ownerId: string;
  targetId: string | null;
  s: number;
  t: number;
  lateralOffset: number;
  position: Vec3;
  remainingLife: number;
  armDelay: number;
}

export interface ShockMineEntity {
  readonly id: number;
  readonly ownerId: string;
  readonly s: number;
  readonly lateralOffset: number;
  readonly position: Vec3;
  remainingLife: number;
  armDelay: number;
}

export interface PulseWaveEntity {
  readonly id: number;
  readonly center: Vec3;
  readonly maxRadius: number;
  readonly maxLife: number;
  readonly colorHex: number;
  remainingLife: number;
  radius: number;
}

export type SkillEventType =
  | 'dash'
  | 'orb_launch'
  | 'orb_hit'
  | 'mine_drop'
  | 'mine_hit'
  | 'shield_activate'
  | 'shield_block'
  | 'knockback'
  | 'phase_blink'
  | 'energy_pad';

export interface SkillEvent {
  readonly type: SkillEventType;
  readonly racerId: string;
  readonly targetId?: string;
  readonly hitCount?: number;
  readonly impulseX?: number;
  readonly impulseZ?: number;
  readonly originX?: number;
  readonly originY?: number;
  readonly originZ?: number;
  readonly position: Vec3;
}

export interface SkillWorldState {
  nextEntityId: number;
  readonly orbs: HomingOrbEntity[];
  readonly mines: ShockMineEntity[];
  readonly pulses: PulseWaveEntity[];
  readonly events: SkillEvent[];
}

export function createSkillWorldState(): SkillWorldState {
  return {
    nextEntityId: 1,
    orbs: [],
    mines: [],
    pulses: [],
    events: [],
  };
}

export function clearSkillWorld(world: SkillWorldState): void {
  world.nextEntityId = 1;
  world.orbs.length = 0;
  world.mines.length = 0;
  world.pulses.length = 0;
  world.events.length = 0;
}

function triggerShieldKnockback(
  world: SkillWorldState,
  defender: SkillRacerRef,
  racers: readonly SkillRacerRef[],
): number {
  const shieldDef = SKILLS_BY_ID.pulse_shield;
  const radius = shieldDef.shieldPulseRadius ?? 10.0;
  const knockback = shieldDef.shieldPulseKnockback ?? 22.0;
  const radiusSq = radius * radius;
  const center = defender.kart.pose.position;

  world.pulses.push({
    id: world.nextEntityId++,
    center: { ...center },
    maxRadius: radius,
    maxLife: 0.45,
    remainingLife: 0.45,
    radius: 1.2,
    colorHex: shieldDef.colorHex,
  });

  let hitCount = 0;
  for (const other of racers) {
    if (other.profile.id === defender.profile.id) continue;
    const dx = other.kart.pose.position.x - center.x;
    const dy = other.kart.pose.position.y - center.y;
    const dz = other.kart.pose.position.z - center.z;
    if (Math.abs(dy) > 4.0) continue;
    const dSq = dx * dx + dz * dz;
    if (dSq > radiusSq) continue;

    const dist = Math.sqrt(Math.max(dSq, 1e-4));
    const nx = dx / dist;
    const nz = dz / dist;
    const strength = knockback * (1 - 0.3 * (dist / radius));

    // Apply -25% forward speed penalty, strong outward shove, knockback grip bypass, and mini-hop
    other.kart.speed *= 0.75;
    other.kart.velocity = addVec3(scaleVec3(other.kart.velocity, 0.75), {
      x: nx * strength,
      y: 0,
      z: nz * strength,
    });
    other.kart.knockbackTimer = Math.max(other.kart.knockbackTimer, 0.42);
    other.kart.hopVelY = Math.max(other.kart.hopVelY, 5.2);
    other.kart.isDrifting = false;
    other.kart.driftDir = 0;
    other.kart.driftCharge = 0;
    other.kart.driftTier = 0;

    hitCount += 1;
    world.events.push({
      type: 'knockback',
      racerId: defender.profile.id,
      targetId: other.profile.id,
      impulseX: nx * strength,
      impulseZ: nz * strength,
      position: { ...other.kart.pose.position },
    });
  }
  return hitCount;
}

function applySpinoutHit(
  victim: SkillRacerRef,
  spinoutDuration: number,
  impulseXZ?: Vec3,
): void {
  victim.kart.spinoutTimer = Math.max(victim.kart.spinoutTimer, spinoutDuration);
  victim.kart.speed *= 0.45;
  victim.kart.velocity = scaleVec3(victim.kart.velocity, 0.45);
  if (impulseXZ) {
    victim.kart.velocity = addVec3(victim.kart.velocity, impulseXZ);
  }
  victim.kart.isDrifting = false;
  victim.kart.driftDir = 0;
  victim.kart.driftCharge = 0;
  victim.kart.driftTier = 0;
}

export interface SkillActivationContext {
  readonly phase?: 'countdown' | 'racing' | 'finished';
  readonly raceElapsed?: number;
  readonly ignoreStartLock?: boolean;
  readonly skillsEnabled?: boolean;
}

export function tryActivateSkill(
  world: SkillWorldState,
  caster: SkillRacerRef,
  racers: readonly SkillRacerRef[],
  track: TrackData,
  context?: SkillActivationContext,
): boolean {
  if (context?.skillsEnabled === false) {
    return false;
  }
  if (!context?.ignoreStartLock) {
    if (context?.phase && context.phase !== 'racing') {
      return false;
    }
    if ((context?.raceElapsed ?? 0) < RACE_START_SKILL_LOCK_SECONDS) {
      return false;
    }
  }
  if (caster.finished) return false;
  if (caster.kart.skillCooldown > 0 || caster.kart.spinoutTimer > 0) {
    return false;
  }

  const def = SKILL_BY_RACER_ID[caster.profile.id];
  if (!def) return false;

  caster.kart.skillCooldown = def.cooldownSeconds;

  if (def.id === 'turbo_dash') {
    const bonus = def.dashSpeedBonus ?? 20;
    caster.kart.dashTimer = def.durationSeconds;
    caster.kart.dashBonusSpeed = bonus;
    caster.kart.boostColorTier = 'dash';
    const minSurgeSpeed = DEFAULT_VEHICLE_TUNING.maxSpeed + bonus * 0.7;
    if (caster.kart.speed < minSurgeSpeed) {
      caster.kart.speed = minSurgeSpeed;
      const fwd = forwardFromYaw(caster.kart.pose.yaw);
      caster.kart.velocity = scaleVec3(fwd, minSurgeSpeed);
    }
    world.events.push({
      type: 'dash',
      racerId: caster.profile.id,
      position: { ...caster.kart.pose.position },
    });
    return true;
  }

  if (def.id === 'homing_orb') {
    // Target the racer directly ahead in race order (rank - 1), or null if 1st
    let targetId: string | null = null;
    if (caster.rank > 1) {
      const ahead = racers.find((r) => r.rank === caster.rank - 1);
      if (ahead) {
        targetId = ahead.profile.id;
      }
    }

    const startS = (caster.kart.trackQuery.s + 2.5) % track.totalLength;
    const sample = getTrackPointAtDistance(track, startS);
    const lat = caster.kart.trackQuery.lateralOffset;
    const pos = addVec3(
      addVec3(sample.position, scaleVec3(sample.right, lat)),
      scaleVec3(sample.up, 0.75),
    );

    world.orbs.push({
      id: world.nextEntityId++,
      ownerId: caster.profile.id,
      targetId,
      s: startS,
      t: sample.t,
      lateralOffset: lat,
      position: pos,
      remainingLife: def.orbLifetime ?? 6.5,
      armDelay: 0.14,
    });

    world.events.push({
      type: 'orb_launch',
      racerId: caster.profile.id,
      targetId: targetId ?? undefined,
      position: { ...pos },
    });
    return true;
  }

  if (def.id === 'shock_mine') {
    const maxMines = def.maxActiveMines ?? 2;
    const ownedIndices: number[] = [];
    for (let i = 0; i < world.mines.length; i++) {
      if (world.mines[i].ownerId === caster.profile.id) {
        ownedIndices.push(i);
      }
    }
    while (ownedIndices.length >= maxMines) {
      const oldestIdx = ownedIndices.shift()!;
      world.mines.splice(oldestIdx, 1);
      for (let k = 0; k < ownedIndices.length; k++) {
        ownedIndices[k] -= 1;
      }
    }

    const fwd = forwardFromYaw(caster.kart.pose.yaw);
    const dropRaw = addVec3(caster.kart.pose.position, scaleVec3(fwd, -2.6));
    const q = queryClosestTrackPoint(track, dropRaw, caster.kart.trackQuery.t);
    const clampedLat = Math.max(
      -q.roadWidth * 0.5 + 0.8,
      Math.min(q.roadWidth * 0.5 - 0.8, q.lateralOffset),
    );
    const dropPos = addVec3(
      addVec3(q.point, scaleVec3(q.right, clampedLat)),
      scaleVec3(q.up, 0.18),
    );

    world.mines.push({
      id: world.nextEntityId++,
      ownerId: caster.profile.id,
      s: q.s,
      lateralOffset: clampedLat,
      position: dropPos,
      remainingLife: def.mineLifetime ?? 15.0,
      armDelay: 0.35,
    });

    world.events.push({
      type: 'mine_drop',
      racerId: caster.profile.id,
      position: { ...dropPos },
    });
    return true;
  }

  if (def.id === 'phase_blink') {
    const blinkDist = def.blinkDistanceMeters ?? 22.0;
    const speedBonus = def.blinkSpeedBonus ?? 8.0;
    const boostDur = def.blinkBoostDuration ?? 0.6;
    const originPos = { ...caster.kart.pose.position };

    const targetS = (caster.kart.trackQuery.s + blinkDist) % track.totalLength;
    const sample = getTrackPointAtDistance(track, targetS);
    const safeHalfW = Math.max(0.5, sample.roadWidth * 0.5 - 2.0);
    const safeLat = Math.max(
      -safeHalfW,
      Math.min(safeHalfW, caster.kart.trackQuery.lateralOffset),
    );
    const destPos = addVec3(sample.position, scaleVec3(sample.right, safeLat));
    const destYaw = yawFromForwardXZ(sample.tangent);
    const destPitch = Math.asin(Math.max(-0.5, Math.min(0.5, sample.tangent.y)));

    caster.kart.pose = {
      position: { x: destPos.x, y: destPos.y, z: destPos.z },
      yaw: destYaw,
      visualSlipYaw: 0,
      pitch: destPitch,
      roll: sample.bank,
      hopOffset: 0,
    };
    caster.kart.prevPose = {
      position: { x: destPos.x, y: destPos.y, z: destPos.z },
      yaw: destYaw,
      visualSlipYaw: 0,
      pitch: destPitch,
      roll: sample.bank,
      hopOffset: 0,
    };
    caster.kart.hopVelY = 0;
    caster.kart.wrongWayDist = 0;
    caster.kart.isWrongWay = false;
    caster.kart.lastValidT = sample.t;
    caster.kart.lastValidLateral = safeLat;
    caster.kart.trackQuery = queryClosestTrackPoint(track, destPos, sample.t);
    caster.kart.isOffRoad = track.hasOffRoadSlowdown
      ? caster.kart.trackQuery.isOffRoad
      : false;

    caster.kart.phaseTimer = Math.max(caster.kart.phaseTimer, def.durationSeconds);
    caster.kart.boostTimer = Math.max(caster.kart.boostTimer, boostDur);
    caster.kart.boostBonusSpeed = Math.max(caster.kart.boostBonusSpeed, speedBonus);
    if (caster.kart.dashTimer <= 0) {
      caster.kart.boostColorTier = 'orange';
    }
    const minSurgeSpeed = DEFAULT_VEHICLE_TUNING.maxSpeed + speedBonus;
    if (caster.kart.speed < minSurgeSpeed) {
      caster.kart.speed = minSurgeSpeed;
    }
    const destFwd = forwardFromYaw(destYaw);
    caster.kart.velocity = scaleVec3(destFwd, caster.kart.speed);

    // Break any active Homing Orb lock-on targeting Kaze
    for (const orb of world.orbs) {
      if (orb.targetId === caster.profile.id) {
        orb.targetId = null;
      }
    }

    world.events.push({
      type: 'phase_blink',
      racerId: caster.profile.id,
      originX: originPos.x,
      originY: originPos.y,
      originZ: originPos.z,
      position: { x: destPos.x, y: destPos.y, z: destPos.z },
    });
    return true;
  }

  // Pulse Shield: activate 3.0s dome AND immediately unleash radial knockback pulse
  caster.kart.shieldTimer = def.durationSeconds;
  const hitCount = triggerShieldKnockback(world, caster, racers);
  world.events.push({
    type: 'shield_activate',
    racerId: caster.profile.id,
    hitCount,
    position: { ...caster.kart.pose.position },
  });
  return true;
}

export function stepSkills(
  world: SkillWorldState,
  racers: readonly SkillRacerRef[],
  track: TrackData,
  dt: number,
): void {
  const orbDef = SKILLS_BY_ID.homing_orb;
  const mineDef = SKILLS_BY_ID.shock_mine;
  const orbSpeed = orbDef.orbSpeed ?? 64;
  const orbHitRadiusSq = Math.pow((orbDef.orbRadius ?? 1.5) + 1.0, 2);
  const mineHitRadiusSq = Math.pow((mineDef.mineTriggerRadius ?? 2.3) + 0.7, 2);

  // Emit energy pad feedback events if any racer triggered one this tick
  for (const r of racers) {
    if (r.kart.energyPadHitThisTick) {
      world.events.push({
        type: 'energy_pad',
        racerId: r.profile.id,
        position: { ...r.kart.pose.position },
      });
    }
  }

  // 1. Update Homing Orbs
  for (let i = world.orbs.length - 1; i >= 0; i--) {
    const orb = world.orbs[i];
    orb.remainingLife -= dt;
    if (orb.armDelay > 0) {
      orb.armDelay = Math.max(0, orb.armDelay - dt);
    }

    if (orb.remainingLife <= 0) {
      world.orbs.splice(i, 1);
      continue;
    }

    orb.s = (orb.s + orbSpeed * dt) % track.totalLength;
    const sample = getTrackPointAtDistance(track, orb.s);
    orb.t = sample.t;

    let desiredLat = 0;
    if (orb.targetId) {
      const target = racers.find((r) => r.profile.id === orb.targetId);
      if (target) {
        desiredLat = target.kart.trackQuery.lateralOffset;
      }
    }
    const maxLat = sample.roadWidth * 0.5 - 1.0;
    desiredLat = Math.max(-maxLat, Math.min(maxLat, desiredLat));
    orb.lateralOffset +=
      (desiredLat - orb.lateralOffset) * (1 - Math.exp(-6.0 * dt));

    orb.position = addVec3(
      addVec3(sample.position, scaleVec3(sample.right, orb.lateralOffset)),
      scaleVec3(sample.up, 0.75),
    );

    // Check collisions against racers
    let hit = false;
    for (const r of racers) {
      if (orb.armDelay > 0 && r.profile.id === orb.ownerId) continue;
      if (r.profile.id === orb.ownerId) continue;
      if (r.kart.phaseTimer > 0) continue;
      const distSq = lengthSqVec3(subVec3(r.kart.pose.position, orb.position));
      if (distSq <= orbHitRadiusSq) {
        if (r.kart.shieldTimer > 0) {
          r.kart.shieldTimer = 0;
          const hitCount = triggerShieldKnockback(world, r, racers);
          world.events.push({
            type: 'shield_block',
            racerId: r.profile.id,
            targetId: orb.ownerId,
            hitCount,
            position: { ...r.kart.pose.position },
          });
        } else {
          applySpinoutHit(r, orbDef.spinoutDuration ?? 1.2);
          world.events.push({
            type: 'orb_hit',
            racerId: orb.ownerId,
            targetId: r.profile.id,
            position: { ...r.kart.pose.position },
          });
        }
        hit = true;
        break;
      }
    }

    if (hit) {
      world.orbs.splice(i, 1);
    }
  }

  // 2. Update Shock Mines
  for (let i = world.mines.length - 1; i >= 0; i--) {
    const mine = world.mines[i];
    mine.remainingLife -= dt;
    if (mine.armDelay > 0) {
      mine.armDelay = Math.max(0, mine.armDelay - dt);
    }

    if (mine.remainingLife <= 0) {
      world.mines.splice(i, 1);
      continue;
    }

    let triggered = false;
    for (const r of racers) {
      if (r.profile.id === mine.ownerId) continue;
      if (r.kart.phaseTimer > 0) continue;
      const delta = subVec3(r.kart.pose.position, mine.position);
      const distSq = delta.x * delta.x + delta.z * delta.z;
      if (distSq <= mineHitRadiusSq && Math.abs(delta.y) <= 2.5) {
        if (r.kart.shieldTimer > 0) {
          r.kart.shieldTimer = 0;
          const hitCount = triggerShieldKnockback(world, r, racers);
          world.events.push({
            type: 'shield_block',
            racerId: r.profile.id,
            targetId: mine.ownerId,
            hitCount,
            position: { ...r.kart.pose.position },
          });
        } else {
          const dist = Math.sqrt(Math.max(distSq, 1e-4));
          const kb = mineDef.knockbackSpeed ?? 12;
          const impulse: Vec3 = {
            x: (delta.x / dist) * kb,
            y: 0,
            z: (delta.z / dist) * kb,
          };
          applySpinoutHit(r, mineDef.spinoutDuration ?? 1.2, impulse);
          world.events.push({
            type: 'mine_hit',
            racerId: mine.ownerId,
            targetId: r.profile.id,
            impulseX: impulse.x,
            impulseZ: impulse.z,
            position: { ...r.kart.pose.position },
          });
        }
        triggered = true;
        break;
      }
    }

    if (triggered) {
      world.mines.splice(i, 1);
    }
  }

  // 3. Update expanding Pulse Shield shockwave rings
  for (let i = world.pulses.length - 1; i >= 0; i--) {
    const p = world.pulses[i];
    p.remainingLife -= dt;
    if (p.remainingLife <= 0) {
      world.pulses.splice(i, 1);
      continue;
    }
    const progress = 1 - p.remainingLife / p.maxLife;
    p.radius = 1.2 + (p.maxRadius - 1.2) * progress;
  }
}

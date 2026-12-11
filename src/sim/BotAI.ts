import type { RacerProfile } from '../config/raceConfig.ts';
import {
  RACE_START_SKILL_LOCK_SECONDS,
  SKILL_BY_RACER_ID,
} from '../config/skills.ts';
import {
  forwardFromYaw,
  rightFromYaw,
  type KartInputFrame,
  type KartState,
} from './KartSim.ts';
import type { SkillWorldState } from './SkillSystem.ts';
import {
  addVec3,
  dotVec3,
  getTrackPointAtDistance,
  scaleVec3,
  subVec3,
  type TrackData,
} from './TrackMath.ts';

export interface BotAIState {
  readonly racerId: string;
  lastProgressS: number;
  stallTimer: number;
  recoveryTimer: number;
  recoverySteer: number;
  driftCooldown: number;
}

export function createBotAIState(racerId: string, initialS: number): BotAIState {
  return {
    racerId,
    lastProgressS: initialS,
    stallTimer: 0,
    recoveryTimer: 0,
    recoverySteer: 1,
    driftCooldown: 0,
  };
}

function forwardTrackDistance(fromS: number, toS: number, totalLength: number): number {
  let d = toS - fromS;
  if (d < 0) d += totalLength;
  return d;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function shouldBotCastSkill(
  kart: Readonly<KartState>,
  profile: RacerProfile,
  allKarts: readonly Readonly<KartState>[],
  skillWorld: Readonly<SkillWorldState> | null,
  track: TrackData,
  cornerAngle: number,
  raceElapsed: number,
): boolean {
  if (raceElapsed < RACE_START_SKILL_LOCK_SECONDS) return false;
  if (kart.skillCooldown > 0 || kart.spinoutTimer > 0) return false;
  const def = SKILL_BY_RACER_ID[profile.id];
  if (!def) return false;

  const totalLen = track.totalLength;
  const currentS = kart.trackQuery.s;

  if (def.id === 'turbo_dash') {
    if (kart.isOffRoad) return true;
    return cornerAngle < 0.28 && kart.speed > 20;
  }

  if (def.id === 'homing_orb') {
    for (const other of allKarts) {
      if (other.id === kart.id) continue;
      const distAhead = forwardTrackDistance(currentS, other.trackQuery.s, totalLen);
      if (distAhead > 5 && distAhead < 130) {
        return true;
      }
    }
    return false;
  }

  if (def.id === 'shock_mine') {
    for (const other of allKarts) {
      if (other.id === kart.id) continue;
      const distBehind = forwardTrackDistance(other.trackQuery.s, currentS, totalLen);
      if (distBehind > 3.5 && distBehind < 20) {
        return true;
      }
    }
    return false;
  }

  if (def.id === 'phase_blink') {
    if (skillWorld) {
      // Dodge incoming Homing Orb targeting us
      for (const orb of skillWorld.orbs) {
        if (orb.targetId === kart.id) {
          const dist = forwardTrackDistance(orb.s, currentS, totalLen);
          if (dist < 42) return true;
        }
      }
      // Jump straight over a Shock Mine ahead on our line
      for (const mine of skillWorld.mines) {
        if (mine.ownerId === kart.id) continue;
        const distAhead = forwardTrackDistance(currentS, mine.s, totalLen);
        if (
          distAhead >= 4 &&
          distAhead <= 19 &&
          Math.abs(mine.lateralOffset - kart.trackQuery.lateralOffset) < 3.5
        ) {
          return true;
        }
      }
    }
    // Overtake a rival ahead or surge down a clean straightaway
    for (const other of allKarts) {
      if (other.id === kart.id) continue;
      const distAhead = forwardTrackDistance(currentS, other.trackQuery.s, totalLen);
      if (distAhead > 3 && distAhead < 24 && cornerAngle < 0.45 && kart.speed > 18) {
        return true;
      }
    }
    return cornerAngle < 0.25 && kart.speed > 26;
  }

  // Pulse Shield: activate if an orb targets us nearby or a rival is close
  if (skillWorld) {
    for (const orb of skillWorld.orbs) {
      if (orb.targetId === kart.id) {
        const dist = forwardTrackDistance(orb.s, currentS, totalLen);
        if (dist < 42) return true;
      }
    }
  }
  for (const other of allKarts) {
    if (other.id === kart.id) continue;
    const dx = other.pose.position.x - kart.pose.position.x;
    const dy = other.pose.position.y - kart.pose.position.y;
    const dz = other.pose.position.z - kart.pose.position.z;
    if (dx * dx + dy * dy + dz * dz < 6.5 * 6.5) {
      return true;
    }
  }
  return false;
}

export function computeBotInput(
  botState: BotAIState,
  kart: Readonly<KartState>,
  profile: RacerProfile,
  allKarts: readonly Readonly<KartState>[],
  track: TrackData,
  dt: number,
  skillWorld: Readonly<SkillWorldState> | null = null,
  raceElapsed = RACE_START_SKILL_LOCK_SECONDS,
  skillsEnabled = true,
): KartInputFrame {
  const currentS = kart.trackQuery.s;
  const totalLen = track.totalLength;
  if (botState.driftCooldown > 0) {
    botState.driftCooldown = Math.max(0, botState.driftCooldown - dt);
  }

  // Stuck guard: detect stalled forward progress while trying to race
  if (botState.recoveryTimer > 0) {
    botState.recoveryTimer = Math.max(0, botState.recoveryTimer - dt);
    return {
      throttle: 0,
      brake: 1,
      steer: botState.recoverySteer,
      drift: false,
      skill: false,
    };
  }

  const movedForward = forwardTrackDistance(botState.lastProgressS, currentS, totalLen);
  const movedBackward = forwardTrackDistance(currentS, botState.lastProgressS, totalLen);
  const netDelta = movedForward < totalLen * 0.5 ? movedForward : -movedBackward;

  if (Math.abs(kart.speed) < 3.0 && Math.abs(netDelta) < 0.4) {
    botState.stallTimer += dt;
    if (botState.stallTimer >= 1.4) {
      botState.stallTimer = 0;
      botState.recoveryTimer = 0.65;
      botState.recoverySteer = kart.trackQuery.lateralOffset >= 0 ? -1 : 1;
      botState.lastProgressS = currentS;
      return {
        throttle: 0,
        brake: 1,
        steer: botState.recoverySteer,
        drift: false,
        skill: false,
      };
    }
  } else {
    botState.stallTimer = Math.max(0, botState.stallTimer - dt * 2);
    if (netDelta > 0.5) {
      botState.lastProgressS = currentS;
    }
  }

  // 1. Sample upcoming spline curvature (+14m to +52m) for apex line & drift planning
  const nearSample = getTrackPointAtDistance(track, currentS + 14);
  const midSample = getTrackPointAtDistance(track, currentS + 34);
  const farSample = getTrackPointAtDistance(track, currentS + 52);

  const nearCrossY =
    nearSample.tangent.x * midSample.tangent.z -
    nearSample.tangent.z * midSample.tangent.x;
  const nearDot =
    nearSample.tangent.x * midSample.tangent.x +
    nearSample.tangent.z * midSample.tangent.z;
  const signedTurnNear = Math.atan2(nearCrossY, nearDot);

  const farCrossY =
    midSample.tangent.x * farSample.tangent.z -
    midSample.tangent.z * farSample.tangent.x;
  const farDot =
    midSample.tangent.x * farSample.tangent.x +
    midSample.tangent.z * farSample.tangent.z;
  const signedTurnFar = Math.atan2(farCrossY, farDot);

  const cornerAngle = Math.abs(signedTurnNear);
  const totalBendAngle = Math.abs(signedTurnNear + signedTurnFar);
  const cornerDir = signedTurnNear >= 0 ? 1 : -1;

  // 2. Decide desired lateral racing line (apex hugging + Boost Pad seeking + obstacle avoidance)
  let desiredLat = profile.preferredLatOffset;
  if (cornerAngle > 0.22) {
    const apexBias = cornerDir * Math.min(3.8, cornerAngle * 4.4);
    desiredLat = profile.preferredLatOffset * 0.35 + apexBias;
  }

  // Seek reachable upcoming boost pads within 4m..48m ahead
  let seekingPad = false;
  for (const pad of track.boostPads) {
    const padS = pad.tCenter * totalLen;
    const distAhead = forwardTrackDistance(currentS, padS, totalLen);
    const latGap = Math.abs(pad.lateralOffset - kart.trackQuery.lateralOffset);
    if (
      distAhead >= 4 &&
      distAhead <= 48 &&
      latGap <= 7.5 &&
      profile.boostPadSeekWeight > 0.4
    ) {
      desiredLat =
        desiredLat * (1 - profile.boostPadSeekWeight) +
        pad.lateralOffset * profile.boostPadSeekWeight;
      seekingPad = true;
      break;
    }
  }

  // Seek energy charge pads if skills are enabled and skill is on cooldown
  if (!seekingPad && skillsEnabled && kart.skillCooldown > 1.5) {
    for (const epad of track.energyPads) {
      const padS = epad.tCenter * totalLen;
      const distAhead = forwardTrackDistance(currentS, padS, totalLen);
      if (distAhead >= 6 && distAhead <= 32) {
        desiredLat = desiredLat * 0.35 + epad.lateralOffset * 0.65;
        break;
      }
    }
  }

  // Dodging visible Shock Mines ahead
  if (skillWorld) {
    for (const mine of skillWorld.mines) {
      if (mine.ownerId === kart.id) continue;
      const distAhead = forwardTrackDistance(currentS, mine.s, totalLen);
      if (distAhead > 2 && distAhead < 22) {
        const latDiff = mine.lateralOffset - desiredLat;
        if (Math.abs(latDiff) < 3.0) {
          desiredLat += mine.lateralOffset >= 0 ? -3.8 : 3.8;
        }
      }
    }
  }

  // Avoid / overtake rival karts directly ahead
  for (const other of allKarts) {
    if (other.id === kart.id) continue;
    const distAhead = forwardTrackDistance(currentS, other.trackQuery.s, totalLen);
    if (distAhead > 0.5 && distAhead < 10.5) {
      const latDiff = other.trackQuery.lateralOffset - kart.trackQuery.lateralOffset;
      if (Math.abs(latDiff) < 2.6) {
        const dodgeDir = other.trackQuery.lateralOffset >= 0 ? -1 : 1;
        desiredLat += dodgeDir * 3.2;
      }
    }
  }

  const safeHalfWidth = kart.trackQuery.roadWidth * 0.5 - 2.3;
  desiredLat = clamp(desiredLat, -safeHalfWidth, safeHalfWidth);

  // 3. Look-ahead target along track spline
  const lookAhead = 13 + Math.max(0, kart.speed) * 0.34;
  const targetSample = getTrackPointAtDistance(track, currentS + lookAhead);
  const targetPos = addVec3(
    targetSample.position,
    scaleVec3(targetSample.right, desiredLat),
  );

  // 4. Steer toward target in kart local XZ frame
  const fwd = forwardFromYaw(kart.pose.yaw);
  const right = rightFromYaw(kart.pose.yaw);
  const toTarget = subVec3(targetPos, kart.pose.position);
  const localFwd = dotVec3(toTarget, fwd);
  const localRight = dotVec3(toTarget, right);
  const angleError = Math.atan2(localRight, Math.max(0.5, localFwd));

  let steer = clamp(angleError * 2.1, -1, 1);

  // 5. Genuine Hop-to-Drift + Counter-Steer + Mini-Turbo Release
  const edgeSafe = Math.abs(kart.trackQuery.lateralOffset) < safeHalfWidth + 0.35;
  const hazardStop =
    kart.isOffRoad ||
    kart.wallHitTimer > 0.02 ||
    kart.knockbackTimer > 0 ||
    kart.spinoutTimer > 0;

  let drift = false;
  if (kart.isDrifting && kart.driftDir !== 0) {
    const remainingNear = signedTurnNear * kart.driftDir;
    const remainingFar = signedTurnFar * kart.driftDir;
    const reachedTargetTier = kart.driftTier >= profile.targetDriftTier;
    const roadStraightening = remainingNear < 0.14 && remainingFar < 0.16;
    const reversingBend = remainingNear < -0.06;

    if (
      hazardStop ||
      !edgeSafe ||
      kart.speed < 18.0 ||
      reversingBend ||
      (roadStraightening && kart.driftTier >= 1) ||
      (reachedTargetTier && remainingNear < 0.28)
    ) {
      // Release cleanly to ignite Blue/Orange/Purple mini-turbo or recover
      drift = false;
      botState.driftCooldown = 0.22;
    } else {
      drift = true;
      // Mid-drift counter-steering using KartSim angular error + gentle charge bias when safe
      const chargeBias =
        !reachedTargetTier &&
        remainingNear > 0.24 &&
        Math.abs(angleError) < 0.22 &&
        kart.trackQuery.lateralOffset * kart.driftDir < safeHalfWidth - 1.4
          ? kart.driftDir * 0.42
          : 0;
      steer = clamp(angleError * 2.45 + chargeBias, -1, 1);
    }
  } else if (
    botState.driftCooldown <= 0 &&
    !hazardStop &&
    edgeSafe &&
    kart.speed > 24.0 &&
    ((cornerAngle > 0.24 && Math.abs(angleError) > 0.16 && Math.sign(angleError) === cornerDir) ||
      (totalBendAngle > 0.44 && cornerAngle > 0.16 && Math.abs(angleError) > 0.16))
  ) {
    drift = true;
    const commitDir = Math.abs(angleError) > 0.16 ? Math.sign(angleError) : cornerDir;
    steer = clamp(commitDir * Math.max(0.45, Math.abs(angleError) * 2.2), -1, 1);
  }

  let throttle = profile.paceFactor;
  if (!drift && Math.abs(angleError) > 0.85 && kart.speed > 26) {
    throttle = 0.55;
  } else if (drift && Math.abs(angleError) > 0.65 && kart.speed > 31) {
    throttle = Math.max(0.75, profile.paceFactor * 0.85);
  }

  const skill = skillsEnabled
    ? shouldBotCastSkill(
        kart,
        profile,
        allKarts,
        skillWorld,
        track,
        cornerAngle,
        raceElapsed,
      )
    : false;

  return {
    throttle,
    brake: 0,
    steer,
    drift,
    skill,
  };
}

import {
  DEFAULT_VEHICLE_TUNING,
  WRONG_WAY_RECOVERY_LOCK,
  WRONG_WAY_RESPAWN_DIST,
  WRONG_WAY_WARNING_DIST,
  type VehicleTuning,
} from '../config/vehicleTuning.ts';
import {
  addVec3,
  dotVec3,
  getStartGridTransform,
  getTrackPointAtT,
  queryBoostPad,
  queryClosestTrackPoint,
  queryEnergyPad,
  scaleVec3,
  type ClosestTrackQuery,
  type TrackData,
  type Vec3,
} from './TrackMath.ts';

export type DriftTier = 0 | 1 | 2 | 3;
export type BoostColorTier = 'none' | 'blue' | 'orange' | 'purple' | 'pad' | 'dash';

export interface KartInputFrame {
  readonly throttle: number;
  readonly brake: number;
  readonly steer: number;
  readonly drift: boolean;
  readonly skill: boolean;
}

export interface KartPose {
  position: Vec3;
  yaw: number;
  visualSlipYaw: number;
  pitch: number;
  roll: number;
  hopOffset: number;
}

export interface KartState {
  readonly id: string;
  pose: KartPose;
  prevPose: KartPose;
  velocity: Vec3;
  /** Signed forward speed along heading (m/s). */
  speed: number;
  /** Smoothed steering wheel angle (-1..1) for visual wheel turn. */
  steerVisual: number;
  /** Cumulative wheel rotation angle (rad) for rolling wheel visuals. */
  wheelSpin: number;
  isDrifting: boolean;
  driftDir: -1 | 0 | 1;
  driftCharge: number;
  driftTier: DriftTier;
  boostTimer: number;
  boostBonusSpeed: number;
  boostColorTier: BoostColorTier;
  miniTurboCount: number;
  hopVelY: number;
  wasDriftPressed: boolean;
  wasSkillPressed: boolean;
  isOffRoad: boolean;
  onBoostPad: boolean;
  onEnergyPad: boolean;
  energyPadLockout: number;
  energyPadHitThisTick: boolean;
  wallHitTimer: number;
  skillCooldown: number;
  dashTimer: number;
  dashBonusSpeed: number;
  shieldTimer: number;
  phaseTimer: number;
  spinoutTimer: number;
  spinoutVisualAngle: number;
  knockbackTimer: number;
  lastValidT: number;
  lastValidLateral: number;
  wrongWayDist: number;
  isWrongWay: boolean;
  wrongWayRespawnCount: number;
  wrongWayRecoveryLockTimer: number;
  trackQuery: ClosestTrackQuery;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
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
  const diff = wrapAngle(b - a);
  return wrapAngle(a + diff * t);
}

function clonePose(p: KartPose): KartPose {
  return {
    position: { x: p.position.x, y: p.position.y, z: p.position.z },
    yaw: p.yaw,
    visualSlipYaw: p.visualSlipYaw,
    pitch: p.pitch,
    roll: p.roll,
    hopOffset: p.hopOffset,
  };
}

export function yawFromForwardXZ(forward: Vec3): number {
  // Local -Z forward at yaw=0: forward = (-sin(yaw), 0, -cos(yaw))
  return Math.atan2(-forward.x, -forward.z);
}

export function forwardFromYaw(yaw: number): Vec3 {
  return {
    x: -Math.sin(yaw),
    y: 0,
    z: -Math.cos(yaw),
  };
}

export function rightFromYaw(yaw: number): Vec3 {
  return {
    x: Math.cos(yaw),
    y: 0,
    z: -Math.sin(yaw),
  };
}

export function createKartState(
  id: string,
  track: TrackData,
  gridSlot = 0,
): KartState {
  const grid = getStartGridTransform(track, gridSlot);
  const yaw = yawFromForwardXZ(grid.forward);
  const query = queryClosestTrackPoint(track, grid.position);
  const roadPitch = Math.asin(clamp(query.tangent.y, -0.5, 0.5));
  const safeHalfW = Math.max(0.5, query.roadWidth * 0.5 - 3.0);
  const initialSafeLat = clamp(query.lateralOffset, -safeHalfW, safeHalfW);

  const initialPose: KartPose = {
    position: { ...grid.position },
    yaw,
    visualSlipYaw: 0,
    pitch: roadPitch,
    roll: query.bank,
    hopOffset: 0,
  };

  return {
    id,
    pose: initialPose,
    prevPose: clonePose(initialPose),
    velocity: { x: 0, y: 0, z: 0 },
    speed: 0,
    steerVisual: 0,
    wheelSpin: 0,
    isDrifting: false,
    driftDir: 0,
    driftCharge: 0,
    driftTier: 0,
    boostTimer: 0,
    boostBonusSpeed: 0,
    boostColorTier: 'none',
    miniTurboCount: 0,
    hopVelY: 0,
    wasDriftPressed: false,
    wasSkillPressed: false,
    isOffRoad: query.isOffRoad,
    onBoostPad: false,
    onEnergyPad: false,
    energyPadLockout: 0,
    energyPadHitThisTick: false,
    wallHitTimer: 0,
    skillCooldown: 0,
    dashTimer: 0,
    dashBonusSpeed: 0,
    shieldTimer: 0,
    phaseTimer: 0,
    spinoutTimer: 0,
    spinoutVisualAngle: 0,
    knockbackTimer: 0,
    lastValidT: query.t,
    lastValidLateral: initialSafeLat,
    wrongWayDist: 0,
    isWrongWay: false,
    wrongWayRespawnCount: 0,
    wrongWayRecoveryLockTimer: 0,
    trackQuery: query,
  };
}

export function resetKartToGrid(
  state: KartState,
  track: TrackData,
  gridSlot = 0,
): void {
  const fresh = createKartState(state.id, track, gridSlot);
  state.pose = fresh.pose;
  state.prevPose = fresh.prevPose;
  state.velocity = fresh.velocity;
  state.speed = 0;
  state.steerVisual = 0;
  state.wheelSpin = 0;
  state.isDrifting = false;
  state.driftDir = 0;
  state.driftCharge = 0;
  state.driftTier = 0;
  state.boostTimer = 0;
  state.boostBonusSpeed = 0;
  state.boostColorTier = 'none';
  state.miniTurboCount = 0;
  state.hopVelY = 0;
  state.wasDriftPressed = false;
  state.wasSkillPressed = false;
  state.isOffRoad = fresh.isOffRoad;
  state.onBoostPad = false;
  state.onEnergyPad = false;
  state.energyPadLockout = 0;
  state.energyPadHitThisTick = false;
  state.wallHitTimer = 0;
  state.skillCooldown = 0;
  state.dashTimer = 0;
  state.dashBonusSpeed = 0;
  state.shieldTimer = 0;
  state.phaseTimer = 0;
  state.spinoutTimer = 0;
  state.spinoutVisualAngle = 0;
  state.knockbackTimer = 0;
  state.lastValidT = fresh.lastValidT;
  state.lastValidLateral = fresh.lastValidLateral;
  state.wrongWayDist = 0;
  state.isWrongWay = false;
  state.wrongWayRespawnCount = 0;
  state.wrongWayRecoveryLockTimer = 0;
  state.trackQuery = fresh.trackQuery;
}

function computeDriftTier(charge: number, tuning: VehicleTuning): DriftTier {
  if (charge >= tuning.driftTier3Time) return 3;
  if (charge >= tuning.driftTier2Time) return 2;
  if (charge >= tuning.driftTier1Time) return 1;
  return 0;
}

export function stepKart(
  state: KartState,
  input: KartInputFrame,
  track: TrackData,
  dt: number,
  tuning: VehicleTuning = DEFAULT_VEHICLE_TUNING,
  trackWrongWay = true,
  skillsEnabled = true,
): void {
  // Snapshot pose before advancing so render can interpolate cleanly
  state.prevPose = clonePose(state.pose);
  const prevTrackT = state.trackQuery.t;

  state.energyPadHitThisTick = false;

  if (state.wallHitTimer > 0) {
    state.wallHitTimer = Math.max(0, state.wallHitTimer - dt);
  }
  if (state.skillCooldown > 0) {
    state.skillCooldown = Math.max(0, state.skillCooldown - dt);
  }
  if (state.energyPadLockout > 0) {
    state.energyPadLockout = Math.max(0, state.energyPadLockout - dt);
  }
  if (state.dashTimer > 0) {
    state.dashTimer = Math.max(0, state.dashTimer - dt);
    if (state.dashTimer === 0) {
      state.dashBonusSpeed = 0;
    }
  }
  if (state.shieldTimer > 0) {
    state.shieldTimer = Math.max(0, state.shieldTimer - dt);
  }
  if (state.phaseTimer > 0) {
    state.phaseTimer = Math.max(0, state.phaseTimer - dt);
  }
  if (state.knockbackTimer > 0) {
    state.knockbackTimer = Math.max(0, state.knockbackTimer - dt);
  }
  const wasInRecoveryLock = state.wrongWayRecoveryLockTimer > 0;
  if (wasInRecoveryLock) {
    state.wrongWayRecoveryLockTimer = Math.max(0, state.wrongWayRecoveryLockTimer - dt);
  }

  // Update active mini-turbo / pad boost timer
  if (state.boostTimer > 0) {
    state.boostTimer = Math.max(0, state.boostTimer - dt);
    if (state.boostTimer === 0) {
      state.boostBonusSpeed = 0;
    }
  }
  if (state.dashTimer > 0) {
    state.boostColorTier = 'dash';
  } else if (state.boostTimer <= 0) {
    state.boostColorTier = 'none';
  } else if (state.boostColorTier === 'dash' || state.boostColorTier === 'none') {
    state.boostColorTier = 'blue';
  }

  // Spin-out stun disables throttle/steering briefly and rotates visual chassis
  const wasSpinningOut = state.spinoutTimer > 0;
  const isSpinningOut = wasSpinningOut;
  if (isSpinningOut) {
    state.spinoutTimer = Math.max(0, state.spinoutTimer - dt);
    state.spinoutVisualAngle += 14.5 * dt;
    if (state.spinoutTimer === 0) {
      state.spinoutVisualAngle = 0;
    }
    state.isDrifting = false;
    state.driftDir = 0;
    state.driftCharge = 0;
    state.driftTier = 0;
  }

  const wasInKnockback = state.knockbackTimer > 0;
  const throttle = isSpinningOut ? 0 : clamp(input.throttle, 0, 1);
  const brake = isSpinningOut || wasInRecoveryLock ? 0 : clamp(input.brake, 0, 1);
  const rawSteer = isSpinningOut || wasInRecoveryLock ? 0 : clamp(input.steer, -1, 1);
  const steer = state.knockbackTimer > 0 ? rawSteer * 0.35 : rawSteer;
  const driftInput = isSpinningOut || wasInRecoveryLock ? false : input.drift;
  const driftJustPressed = driftInput && !state.wasDriftPressed;
  state.wasDriftPressed = driftInput;

  // 1. Drift initiation, hold, charge, and mini-turbo release
  if (driftJustPressed && !state.isDrifting) {
    if (state.pose.hopOffset <= 0.001) {
      state.hopVelY = tuning.hopVelocity;
    }
    if (state.speed >= tuning.minDriftSpeed && Math.abs(steer) > 0.15) {
      state.isDrifting = true;
      state.driftDir = steer < 0 ? -1 : 1;
      state.driftCharge = 0;
      state.driftTier = 0;
    }
  } else if (driftInput && !state.isDrifting) {
    if (
      state.speed >= tuning.minDriftSpeed &&
      Math.abs(steer) > 0.25 &&
      state.pose.hopOffset > 0.01
    ) {
      state.isDrifting = true;
      state.driftDir = steer < 0 ? -1 : 1;
      state.driftCharge = 0;
      state.driftTier = 0;
    }
  }

  if (state.isDrifting) {
    if (!driftInput || state.speed < tuning.minDriftSpeed * 0.75) {
      if (state.driftTier > 0 && state.speed >= tuning.minDriftSpeed * 0.75) {
        const tierIdx = state.driftTier - 1;
        const bonus = tuning.miniTurboSpeedBonus[tierIdx];
        const duration = tuning.miniTurboDurations[tierIdx];
        state.boostTimer = Math.max(state.boostTimer, duration);
        state.boostBonusSpeed = Math.max(state.boostBonusSpeed, bonus);
        state.speed = Math.max(state.speed, tuning.maxSpeed + bonus * 0.75);
        state.miniTurboCount += 1;
        if (state.dashTimer <= 0) {
          state.boostColorTier =
            state.driftTier === 3 ? 'purple' : state.driftTier === 2 ? 'orange' : 'blue';
        }
      }
      state.isDrifting = false;
      state.driftDir = 0;
      state.driftCharge = 0;
      state.driftTier = 0;
    } else {
      const intoDrift = steer * state.driftDir;
      const chargeRate = 1.0 + Math.max(-0.35, intoDrift * 0.45);
      state.driftCharge += dt * chargeRate;
      state.driftTier = computeDriftTier(state.driftCharge, tuning);
    }
  }

  // 2. Hop vertical physics
  if (state.pose.hopOffset > 0 || state.hopVelY > 0) {
    state.pose.hopOffset += state.hopVelY * dt;
    state.hopVelY -= tuning.hopGravity * dt;
    if (state.pose.hopOffset <= 0) {
      state.pose.hopOffset = 0;
      state.hopVelY = 0;
    }
  }

  // 3. Steering & Yaw update
  const forward = forwardFromYaw(state.pose.yaw);
  const forwardVel = dotVec3(state.velocity, forward);
  const speedRatio = clamp(Math.abs(forwardVel) / 10, 0, 1);

  let yawDelta = 0;
  let effectiveLean = steer;
  if (state.isDrifting && state.driftDir !== 0) {
    const signedSteerRate =
      state.driftDir * tuning.driftBaseTurnRate + steer * tuning.driftSteerModulation;
    yawDelta = -signedSteerRate * dt;
    effectiveLean = state.driftDir * 0.8 + steer * 0.35;
  } else if (!isSpinningOut) {
    const reverseSign = forwardVel < -0.5 ? -1 : 1;
    yawDelta = -steer * tuning.steerRate * speedRatio * reverseSign * dt;
  }

  state.pose.yaw = wrapAngle(state.pose.yaw + yawDelta);
  state.steerVisual = lerp(state.steerVisual, steer, 1 - Math.exp(-14 * dt));

  const targetSlipYaw = state.isDrifting
    ? -state.driftDir * tuning.driftVisualSlipAngle
    : 0;
  state.pose.visualSlipYaw = lerp(
    state.pose.visualSlipYaw,
    targetSlipYaw,
    1 - Math.exp(-10 * dt),
  );

  // Recompute heading basis after yaw update
  const newForward = forwardFromYaw(state.pose.yaw);
  const newRight = rightFromYaw(state.pose.yaw);

  // 4. Longitudinal acceleration, boost, dash, and off-road drag
  let fwdSpeed = dotVec3(state.velocity, newForward);
  let latSpeed = dotVec3(state.velocity, newRight);

  const queryBefore = state.trackQuery;
  const rawOffRoad = queryBefore.isOffRoad;
  // Apex Turbo Dash (and zero-off-road tracks like Orbital Tube) ignore grass slowdown
  const effectiveOffRoad =
    track.hasOffRoadSlowdown && rawOffRoad && state.dashTimer <= 0;
  const activeBonusSpeed = Math.max(
    state.boostTimer > 0 ? state.boostBonusSpeed : 0,
    state.dashTimer > 0 ? state.dashBonusSpeed : 0,
  );
  const isSurging = state.boostTimer > 0 || state.dashTimer > 0;
  const activeMaxSpeed =
    (effectiveOffRoad ? tuning.offRoadMaxSpeed : tuning.maxSpeed) + activeBonusSpeed;

  const accelScale = isSurging ? tuning.boostAccelerationFactor : 1.0;

  if (isSurging && !isSpinningOut) {
    const targetSurgeSpeed = tuning.maxSpeed + activeBonusSpeed;
    if (fwdSpeed < targetSurgeSpeed) {
      fwdSpeed = Math.min(
        targetSurgeSpeed,
        fwdSpeed + tuning.acceleration * accelScale * dt,
      );
    }
  }

  if (isSpinningOut) {
    const spinDrag = tuning.coastDeceleration * 2.2 * dt;
    if (Math.abs(fwdSpeed) <= spinDrag) {
      fwdSpeed = 0;
    } else {
      fwdSpeed -= Math.sign(fwdSpeed) * spinDrag;
    }
  } else if (throttle > 0) {
    if (fwdSpeed < activeMaxSpeed) {
      fwdSpeed = Math.min(
        activeMaxSpeed,
        fwdSpeed + throttle * tuning.acceleration * dt,
      );
    }
  } else if (brake > 0) {
    if (fwdSpeed > 0.5) {
      fwdSpeed = Math.max(0, fwdSpeed - brake * tuning.brakeDeceleration * dt);
    } else {
      fwdSpeed = Math.max(
        -tuning.maxReverseSpeed,
        fwdSpeed - brake * tuning.acceleration * 0.7 * dt,
      );
    }
  } else {
    const drag = tuning.coastDeceleration * dt;
    if (Math.abs(fwdSpeed) <= drag) {
      fwdSpeed = 0;
    } else {
      fwdSpeed -= Math.sign(fwdSpeed) * drag;
    }
  }

  if (effectiveOffRoad && !isSurging && fwdSpeed > tuning.offRoadMaxSpeed) {
    fwdSpeed = Math.max(
      tuning.offRoadMaxSpeed,
      fwdSpeed - tuning.offRoadDrag * dt,
    );
  }

  if (!isSurging && fwdSpeed > tuning.maxSpeed && !effectiveOffRoad) {
    fwdSpeed = Math.max(tuning.maxSpeed, fwdSpeed - tuning.coastDeceleration * 1.1 * dt);
  }

  // 5. Lateral grip (temporarily relaxed during knockback so shoves displace rivals cleanly)
  const gripRate =
    state.knockbackTimer > 0
      ? 1.6
      : state.isDrifting
        ? tuning.driftLateralGrip
        : tuning.normalLateralGrip;
  latSpeed *= Math.exp(-gripRate * dt);

  state.velocity = addVec3(
    scaleVec3(newForward, fwdSpeed),
    scaleVec3(newRight, latSpeed),
  );
  state.speed = fwdSpeed;

  // 6. Integrate XZ position
  state.pose.position = {
    x: state.pose.position.x + state.velocity.x * dt,
    y: state.pose.position.y,
    z: state.pose.position.z + state.velocity.z * dt,
  };

  // 7. Query track surface, apply outer guardrail wall response, and snap Y to road/shoulder
  let query = queryClosestTrackPoint(track, state.pose.position, state.trackQuery.t);
  const wallLimit = query.roadWidth * 0.5 + track.wallShoulderWidth;

  if (Math.abs(query.lateralOffset) > wallLimit) {
    const sign = query.lateralOffset >= 0 ? 1 : -1;
    const clampedPos = addVec3(
      query.point,
      scaleVec3(query.right, sign * wallLimit),
    );
    state.pose.position = {
      x: clampedPos.x,
      y: clampedPos.y,
      z: clampedPos.z,
    };

    const vTan = dotVec3(state.velocity, query.tangent);
    let vRight = dotVec3(state.velocity, query.right);
    const outwardSpeed = vRight * sign;
    if (outwardSpeed > 0) {
      const isHardImpact = outwardSpeed > 3.5;
      vRight = isHardImpact ? -vRight * tuning.wallRestitution : 0;
      const scrapeFactor = isHardImpact
        ? tuning.wallSpeedScrub
        : Math.exp(-1.5 * dt);
      const scrubbedTan = vTan * scrapeFactor;
      state.velocity = addVec3(
        scaleVec3(query.tangent, scrubbedTan),
        scaleVec3(query.right, vRight),
      );
      state.speed = dotVec3(state.velocity, newForward);
      if (isHardImpact) {
        state.wallHitTimer = 0.25;
      }

      const trackYaw = yawFromForwardXZ(query.tangent);
      state.pose.yaw = lerpAngle(state.pose.yaw, trackYaw, 1 - Math.exp(-9 * dt));
    }

    query = queryClosestTrackPoint(track, state.pose.position, query.t);
  }

  const surfacePoint = addVec3(
    query.point,
    scaleVec3(query.right, query.lateralOffset),
  );
  state.pose.position = {
    x: state.pose.position.x,
    y: surfacePoint.y,
    z: state.pose.position.z,
  };

  // 8. Check boost pads
  const boostPad = queryBoostPad(track, state.pose.position);
  state.onBoostPad = boostPad !== null;
  if (boostPad) {
    state.boostTimer = Math.max(state.boostTimer, tuning.boostPadDuration);
    state.boostBonusSpeed = Math.max(
      state.boostBonusSpeed,
      tuning.boostPadSpeedBonus,
    );
    if (state.dashTimer <= 0) {
      state.boostColorTier = 'pad';
    }
    state.speed = Math.max(state.speed, tuning.maxSpeed + tuning.boostPadSpeedBonus * 0.8);
    const boostForward = forwardFromYaw(state.pose.yaw);
    if (dotVec3(state.velocity, boostForward) < state.speed) {
      state.velocity = scaleVec3(boostForward, state.speed);
    }
  }

  // 9. Check energy charge pads (reduces active skill cooldown once per pass when skills enabled)
  if (skillsEnabled) {
    const energyPad = queryEnergyPad(track, state.pose.position);
    state.onEnergyPad = energyPad !== null;
    if (energyPad && state.energyPadLockout <= 0) {
      if (state.skillCooldown > 0) {
        state.skillCooldown = Math.max(
          0,
          state.skillCooldown - energyPad.cooldownReductionSeconds,
        );
        state.energyPadHitThisTick = true;
      }
      state.energyPadLockout = 1.2;
    }
  } else {
    state.onEnergyPad = false;
  }

  // 10. Update visual pitch/roll and wheel spin
  const roadPitch = Math.asin(clamp(query.tangent.y, -0.5, 0.5));
  const accelPitch = throttle * 0.035 - brake * 0.045;
  const targetPitch = roadPitch + accelPitch;
  const targetRoll = query.bank - effectiveLean * 0.09 * speedRatio;

  state.pose.pitch = lerp(state.pose.pitch, targetPitch, 1 - Math.exp(-12 * dt));
  state.pose.roll = lerp(state.pose.roll, targetRoll, 1 - Math.exp(-12 * dt));
  state.wheelSpin += (state.speed * dt) / 0.28;

  state.isOffRoad = track.hasOffRoadSlowdown ? query.isOffRoad : false;
  state.trackQuery = query;

  // 11. Wrong-Way Detection & Auto-Respawn (paused during spinout, knockback, recovery lock, or non-racing states)
  if (!trackWrongWay) {
    state.isWrongWay = false;
    return;
  }
  if (wasSpinningOut || wasInKnockback || wasInRecoveryLock) {
    return;
  }

  let deltaT = query.t - prevTrackT;
  if (deltaT > 0.5) deltaT -= 1;
  if (deltaT < -0.5) deltaT += 1;
  const deltaMeters = deltaT * track.totalLength;

  const headingDot = dotVec3(forwardFromYaw(state.pose.yaw), query.tangent);
  if (deltaMeters < -0.01 && deltaMeters > -5.0) {
    state.wrongWayDist += -deltaMeters;
  } else if (deltaMeters > 0.02 && deltaMeters < 5.0 && headingDot > 0.25) {
    state.wrongWayDist = Math.max(0, state.wrongWayDist - deltaMeters * 2.0);
  }

  if (headingDot > 0.35 && deltaMeters > 0.01 && state.wrongWayDist <= 0.5) {
    state.lastValidT = query.t;
    const safeHalfW = Math.max(0.5, query.roadWidth * 0.5 - 3.0);
    state.lastValidLateral = clamp(query.lateralOffset, -safeHalfW, safeHalfW);
  }

  state.isWrongWay =
    state.wrongWayDist >= WRONG_WAY_WARNING_DIST ||
    (state.speed > 4 && headingDot < -0.35);

  if (state.wrongWayDist >= WRONG_WAY_RESPAWN_DIST) {
    const respawnSample = getTrackPointAtT(track, state.lastValidT);
    const safeHalfW = Math.max(0.5, respawnSample.roadWidth * 0.5 - 3.0);
    const safeLat = clamp(state.lastValidLateral, -safeHalfW, safeHalfW);
    const respawnPos = addVec3(
      respawnSample.position,
      scaleVec3(respawnSample.right, safeLat),
    );
    const respawnYaw = yawFromForwardXZ(respawnSample.tangent);
    const respawnPitch = Math.asin(clamp(respawnSample.tangent.y, -0.5, 0.5));

    state.pose = {
      position: { x: respawnPos.x, y: respawnPos.y, z: respawnPos.z },
      yaw: respawnYaw,
      visualSlipYaw: 0,
      pitch: respawnPitch,
      roll: respawnSample.bank,
      hopOffset: 0,
    };
    state.prevPose = clonePose(state.pose);
    state.velocity = { x: 0, y: 0, z: 0 };
    state.speed = 0;
    state.steerVisual = 0;
    state.hopVelY = 0;
    state.isDrifting = false;
    state.driftDir = 0;
    state.driftCharge = 0;
    state.driftTier = 0;
    state.wrongWayDist = 0;
    state.isWrongWay = false;
    state.wrongWayRecoveryLockTimer = WRONG_WAY_RECOVERY_LOCK;
    state.wrongWayRespawnCount += 1;

    const refreshedQuery = queryClosestTrackPoint(
      track,
      state.pose.position,
      state.lastValidT,
    );
    state.trackQuery = refreshedQuery;
    state.isOffRoad = track.hasOffRoadSlowdown ? refreshedQuery.isOffRoad : false;
  }
}

export function interpolateKartPose(state: KartState, alpha: number): KartPose {
  const a = clamp(alpha, 0, 1);
  return {
    position: {
      x: lerp(state.prevPose.position.x, state.pose.position.x, a),
      y: lerp(state.prevPose.position.y, state.pose.position.y, a),
      z: lerp(state.prevPose.position.z, state.pose.position.z, a),
    },
    yaw: lerpAngle(state.prevPose.yaw, state.pose.yaw, a),
    visualSlipYaw: lerp(state.prevPose.visualSlipYaw, state.pose.visualSlipYaw, a),
    pitch: lerp(state.prevPose.pitch, state.pose.pitch, a),
    roll: lerp(state.prevPose.roll, state.pose.roll, a),
    hopOffset: lerp(state.prevPose.hopOffset, state.pose.hopOffset, a),
  };
}

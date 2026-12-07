export const SIM_FIXED_DT = 1 / 60;
export const MAX_SIM_SUBSTEPS = 4;

export const WRONG_WAY_WARNING_DIST = 2.5;
export const WRONG_WAY_RESPAWN_DIST = 12.5;
export const WRONG_WAY_RECOVERY_LOCK = 0.25;

export interface VehicleTuning {
  /** Base top forward speed on asphalt (m/s). */
  readonly maxSpeed: number;
  /** Maximum reverse speed (m/s). */
  readonly maxReverseSpeed: number;
  /** Forward acceleration rate (m/s^2). */
  readonly acceleration: number;
  /** Braking / reverse acceleration rate (m/s^2). */
  readonly brakeDeceleration: number;
  /** Natural rolling drag when coasting (m/s^2). */
  readonly coastDeceleration: number;
  /** Lateral grip rate when not drifting (1/s) — higher = less sideways slide. */
  readonly normalLateralGrip: number;
  /** Lateral grip rate while drifting (1/s) — lower = controlled power-slide. */
  readonly driftLateralGrip: number;
  /** Base steering angular speed at optimal speed (rad/s). */
  readonly steerRate: number;
  /** Minimum speed needed to enter or sustain a drift (m/s). */
  readonly minDriftSpeed: number;
  /** Base drift angular rate in the locked drift direction (rad/s). */
  readonly driftBaseTurnRate: number;
  /** Additional steering modulation range while drifting (rad/s). */
  readonly driftSteerModulation: number;
  /** Visual chassis yaw kick angle while drifting (rad). */
  readonly driftVisualSlipAngle: number;
  /** Drift charge thresholds in seconds for Tier 1 / 2 / 3 mini-turbos. */
  readonly driftTier1Time: number;
  readonly driftTier2Time: number;
  readonly driftTier3Time: number;
  /** Mini-turbo duration & bonus top speed per tier. */
  readonly miniTurboDurations: readonly [number, number, number];
  readonly miniTurboSpeedBonus: readonly [number, number, number];
  /** Boost pad duration & bonus top speed. */
  readonly boostPadDuration: number;
  readonly boostPadSpeedBonus: number;
  /** Extra acceleration multiplier while any boost is active. */
  readonly boostAccelerationFactor: number;
  /** Off-road speed cap (m/s) and extra drag (m/s^2). */
  readonly offRoadMaxSpeed: number;
  readonly offRoadDrag: number;
  /** Distance past road half-width before hitting the outer guardrail wall (m). */
  readonly wallShoulderWidth: number;
  /** Normal velocity bounce factor on wall collision (0..1). */
  readonly wallRestitution: number;
  /** Tangential speed retention multiplier on wall collision (0..1). */
  readonly wallSpeedScrub: number;
  /** Drift initiation hop initial vertical velocity (m/s) and gravity (m/s^2). */
  readonly hopVelocity: number;
  readonly hopGravity: number;
}

export const DEFAULT_VEHICLE_TUNING: VehicleTuning = {
  maxSpeed: 38,
  maxReverseSpeed: 12,
  acceleration: 28,
  brakeDeceleration: 38,
  coastDeceleration: 12,
  normalLateralGrip: 11.5,
  driftLateralGrip: 3.4,
  steerRate: 2.05,
  minDriftSpeed: 12,
  driftBaseTurnRate: 0.72,
  driftSteerModulation: 0.50,
  driftVisualSlipAngle: 0.30,
  driftTier1Time: 0.55,
  driftTier2Time: 1.25,
  driftTier3Time: 2.05,
  miniTurboDurations: [0.65, 1.15, 1.75],
  miniTurboSpeedBonus: [8, 13, 18],
  boostPadDuration: 1.2,
  boostPadSpeedBonus: 18,
  boostAccelerationFactor: 2.2,
  offRoadMaxSpeed: 21,
  offRoadDrag: 26,
  wallShoulderWidth: 2.0,
  wallRestitution: 0.28,
  wallSpeedScrub: 0.8,
  hopVelocity: 4.8,
  hopGravity: 32,
};

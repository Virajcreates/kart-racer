export type SkillId = 'turbo_dash' | 'homing_orb' | 'shock_mine' | 'pulse_shield' | 'phase_blink';

export const RACE_START_SKILL_LOCK_SECONDS = 3.0;

export function getSkillStartLockRemaining(state: {
  readonly phase: string;
  readonly raceElapsed: number;
}): number {
  if (state.phase === 'countdown') {
    return RACE_START_SKILL_LOCK_SECONDS;
  }
  if (state.phase === 'racing') {
    return Math.max(0, RACE_START_SKILL_LOCK_SECONDS - state.raceElapsed);
  }
  return 0;
}

export interface SkillDefinition {
  readonly id: SkillId;
  readonly racerId: string;
  readonly name: string;
  readonly shortDesc: string;
  readonly cooldownSeconds: number;
  readonly durationSeconds: number;
  readonly colorHex: number;
  readonly accentCss: string;
  // Skill-specific parameters
  readonly dashSpeedBonus?: number;
  readonly dashBumpMultiplier?: number;
  readonly orbSpeed?: number;
  readonly orbRadius?: number;
  readonly orbLifetime?: number;
  readonly mineLifetime?: number;
  readonly maxActiveMines?: number;
  readonly mineTriggerRadius?: number;
  readonly spinoutDuration?: number;
  readonly knockbackSpeed?: number;
  readonly shieldPulseRadius?: number;
  readonly shieldPulseKnockback?: number;
  readonly blinkDistanceMeters?: number;
  readonly blinkSpeedBonus?: number;
  readonly blinkBoostDuration?: number;
}

export const SKILLS_BY_ID: Record<SkillId, SkillDefinition> = {
  turbo_dash: {
    id: 'turbo_dash',
    racerId: 'racer-apex',
    name: 'Turbo Dash',
    shortDesc: '1.6s surge, ignores grass slowdown & bumps rivals harder.',
    cooldownSeconds: 8.0,
    durationSeconds: 1.6,
    colorHex: 0xff453a,
    accentCss: '#ff453a',
    dashSpeedBonus: 20,
    dashBumpMultiplier: 1.85,
  },
  homing_orb: {
    id: 'homing_orb',
    racerId: 'racer-nova',
    name: 'Homing Orb',
    shortDesc: 'Spline-seeking orb that spins out the racer ahead.',
    cooldownSeconds: 10.0,
    durationSeconds: 0,
    colorHex: 0x00e5ff,
    accentCss: '#00e5ff',
    orbSpeed: 64,
    orbRadius: 1.5,
    orbLifetime: 6.5,
    spinoutDuration: 1.2,
  },
  shock_mine: {
    id: 'shock_mine',
    racerId: 'racer-vex',
    name: 'Shock Mine',
    shortDesc: 'Drops a 15s hazard behind (max 2) that stuns rivals.',
    cooldownSeconds: 8.0,
    durationSeconds: 0,
    colorHex: 0xc084fc,
    accentCss: '#c084fc',
    mineLifetime: 15.0,
    maxActiveMines: 2,
    mineTriggerRadius: 2.3,
    spinoutDuration: 1.2,
    knockbackSpeed: 12,
  },
  pulse_shield: {
    id: 'pulse_shield',
    racerId: 'racer-aegis',
    name: 'Pulse Shield',
    shortDesc: '3s barrier blocks 1 hit and blasts nearby karts back.',
    cooldownSeconds: 10.0,
    durationSeconds: 3.0,
    colorHex: 0x10b981,
    accentCss: '#10b981',
    shieldPulseRadius: 10.0,
    shieldPulseKnockback: 22,
  },
  phase_blink: {
    id: 'phase_blink',
    racerId: 'racer-kaze',
    name: 'Phase Blink',
    shortDesc: 'Teleports +22m ahead, dodges orbs/mines & bursts out +8 m/s.',
    cooldownSeconds: 9.0,
    durationSeconds: 0.45,
    colorHex: 0xf59e0b,
    accentCss: '#f59e0b',
    blinkDistanceMeters: 22.0,
    blinkSpeedBonus: 8.0,
    blinkBoostDuration: 0.6,
  },
};

export const SKILL_BY_RACER_ID: Record<string, SkillDefinition> = {
  'racer-apex': SKILLS_BY_ID.turbo_dash,
  'racer-nova': SKILLS_BY_ID.homing_orb,
  'racer-vex': SKILLS_BY_ID.shock_mine,
  'racer-aegis': SKILLS_BY_ID.pulse_shield,
  'racer-kaze': SKILLS_BY_ID.phase_blink,
};

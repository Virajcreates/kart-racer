export const TOTAL_LAPS = 3;
export const COUNTDOWN_DURATION = 3.0;
export const GO_BANNER_DURATION = 1.0;
export const MAX_RACERS = 4;

export interface RacerProfile {
  readonly id: string;
  readonly name: string;
  readonly colorHex: number;
  readonly preferredLatOffset: number;
  readonly paceFactor: number;
  readonly boostPadSeekWeight: number;
}

export const RACER_ROSTER: readonly RacerProfile[] = [
  {
    id: 'racer-apex',
    name: 'Apex',
    colorHex: 0xff3b30, // Crimson Red (Player default slot 0)
    preferredLatOffset: 0.0,
    paceFactor: 1.0,
    boostPadSeekWeight: 1.0,
  },
  {
    id: 'racer-nova',
    name: 'Nova',
    colorHex: 0x0ea5e9, // Electric Cyan-Blue
    preferredLatOffset: -2.2,
    paceFactor: 0.985,
    boostPadSeekWeight: 0.9,
  },
  {
    id: 'racer-vex',
    name: 'Vex',
    colorHex: 0xa855f7, // Neon Violet
    preferredLatOffset: 2.2,
    paceFactor: 0.955,
    boostPadSeekWeight: 0.75,
  },
  {
    id: 'racer-aegis',
    name: 'Aegis',
    colorHex: 0x10b981, // Emerald Green
    preferredLatOffset: -0.8,
    paceFactor: 0.93,
    boostPadSeekWeight: 0.65,
  },
];

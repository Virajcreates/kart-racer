export const TOTAL_LAPS = 3;
export const COUNTDOWN_DURATION = 3.0;
export const GO_BANNER_DURATION = 1.0;
export const MAX_RACERS = 4;
export const MAX_SOLO_RACERS = 5;

export type CharacterId = 'apex' | 'nova' | 'vex' | 'aegis' | 'kaze';
export type LineupTuple = readonly CharacterId[];

export const ALL_CHARACTERS: LineupTuple = ['apex', 'nova', 'vex', 'aegis', 'kaze'];
export const DEFAULT_LINEUP: readonly [CharacterId, CharacterId, CharacterId, CharacterId] = [
  'apex',
  'nova',
  'vex',
  'aegis',
];

export interface RacerProfile {
  readonly characterId: CharacterId;
  readonly id: string;
  readonly name: string;
  readonly colorHex: number;
  readonly preferredLatOffset: number;
  readonly paceFactor: number;
  readonly boostPadSeekWeight: number;
  readonly targetDriftTier: 1 | 2 | 3;
}

export const RACER_ROSTER: readonly RacerProfile[] = [
  {
    characterId: 'apex',
    id: 'racer-apex',
    name: 'Apex',
    colorHex: 0xff3b30, // Crimson Red
    preferredLatOffset: 0.0,
    paceFactor: 1.0,
    boostPadSeekWeight: 1.0,
    targetDriftTier: 3,
  },
  {
    characterId: 'nova',
    id: 'racer-nova',
    name: 'Nova',
    colorHex: 0x0ea5e9, // Electric Cyan-Blue
    preferredLatOffset: -2.2,
    paceFactor: 0.986,
    boostPadSeekWeight: 0.92,
    targetDriftTier: 2,
  },
  {
    characterId: 'vex',
    id: 'racer-vex',
    name: 'Vex',
    colorHex: 0xa855f7, // Neon Violet
    preferredLatOffset: 2.2,
    paceFactor: 0.965,
    boostPadSeekWeight: 0.82,
    targetDriftTier: 2,
  },
  {
    characterId: 'aegis',
    id: 'racer-aegis',
    name: 'Aegis',
    colorHex: 0x10b981, // Emerald Green
    preferredLatOffset: -0.8,
    paceFactor: 0.942,
    boostPadSeekWeight: 0.72,
    targetDriftTier: 1,
  },
  {
    characterId: 'kaze',
    id: 'racer-kaze',
    name: 'Kaze',
    colorHex: 0xf59e0b, // Electric Amber-Gold
    preferredLatOffset: 1.4,
    paceFactor: 0.994,
    boostPadSeekWeight: 0.96,
    targetDriftTier: 3,
  },
];

export const RACER_BY_CHARACTER_ID: Record<CharacterId, RacerProfile> = {
  apex: RACER_ROSTER[0],
  nova: RACER_ROSTER[1],
  vex: RACER_ROSTER[2],
  aegis: RACER_ROSTER[3],
  kaze: RACER_ROSTER[4],
};

export const RACER_BY_ID: Record<string, RacerProfile> = {
  'racer-apex': RACER_ROSTER[0],
  'racer-nova': RACER_ROSTER[1],
  'racer-vex': RACER_ROSTER[2],
  'racer-aegis': RACER_ROSTER[3],
  'racer-kaze': RACER_ROSTER[4],
};

export function characterIdFromRacerId(racerId: string): CharacterId {
  const profile = RACER_BY_ID[racerId];
  return profile ? profile.characterId : 'apex';
}

export function buildSoloLineup(playerCharacter: CharacterId): LineupTuple {
  const others = RACER_ROSTER.map((r) => r.characterId).filter(
    (cid) => cid !== playerCharacter,
  );
  return [playerCharacter, ...others];
}

export function normalizeLineup(
  candidate?: readonly CharacterId[],
  fallback: LineupTuple = DEFAULT_LINEUP,
  targetLength = candidate?.length === 5 ? MAX_SOLO_RACERS : fallback.length,
): LineupTuple {
  const desiredCount = Math.max(MAX_RACERS, Math.min(RACER_ROSTER.length, targetLength));
  const seen = new Set<CharacterId>();
  const out: CharacterId[] = [];
  if (candidate) {
    for (const cid of candidate) {
      if (cid in RACER_BY_CHARACTER_ID && !seen.has(cid)) {
        seen.add(cid);
        out.push(cid);
        if (out.length === desiredCount) break;
      }
    }
  }
  for (const cid of fallback) {
    if (out.length === desiredCount) break;
    if (!seen.has(cid)) {
      seen.add(cid);
      out.push(cid);
    }
  }
  for (const r of RACER_ROSTER) {
    if (out.length === desiredCount) break;
    if (!seen.has(r.characterId)) {
      seen.add(r.characterId);
      out.push(r.characterId);
    }
  }
  return out;
}

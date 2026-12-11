import {
  buildSoloLineup,
  RACER_BY_CHARACTER_ID,
  type CharacterId,
} from '../config/raceConfig.ts';
import type { TrackId } from '../config/tracks.ts';
import {
  snapshotRoundStandings,
  type RaceState,
  type RoundStandingEntry,
} from './RaceSim.ts';

export type TournamentRuleset = 'skills' | 'no_skills';

export interface TournamentRoundSpec {
  readonly roundIndex: number;
  readonly roundNumber: number;
  readonly trackId: TrackId;
  readonly gpName: string;
}

export const TOURNAMENT_CALENDAR: readonly TournamentRoundSpec[] = [
  {
    roundIndex: 0,
    roundNumber: 1,
    trackId: 'sunset_circuit',
    gpName: 'Sunset Grand Prix',
  },
  {
    roundIndex: 1,
    roundNumber: 2,
    trackId: 'orbital_tube',
    gpName: 'Orbital Zero-G Grand Prix',
  },
  {
    roundIndex: 2,
    roundNumber: 3,
    trackId: 'canyon_mirage',
    gpName: 'Canyon Mirage Grand Prix',
  },
  {
    roundIndex: 3,
    roundNumber: 4,
    trackId: 'temple_canopy',
    gpName: 'Temple Canopy Grand Prix',
  },
  {
    roundIndex: 4,
    roundNumber: 5,
    trackId: 'neo_tokyo_drift',
    gpName: 'Neo-Tokyo Midnight Finale',
  },
];

export const F1_POINTS_TABLE: readonly number[] = [25, 18, 15, 12, 10];
export const FASTEST_LAP_BONUS = 1;

export interface TournamentDriverStanding {
  readonly characterId: CharacterId;
  readonly name: string;
  readonly colorHex: number;
  readonly isPlayer: boolean;
  points: number;
  lastRoundPoints: number;
  lastRoundRank: number | null;
  lastRoundTime: number | null;
  gotFastestLapThisRound: boolean;
  wins: number;
  podiums: number;
  fastestLaps: number;
  totalRaceTime: number;
  readonly roundRanks: number[];
}

export interface RoundDriverResult extends RoundStandingEntry {
  readonly basePoints: number;
  readonly fastestLapPoints: number;
  readonly pointsEarned: number;
}

export interface TournamentState {
  readonly playerCharacter: CharacterId;
  readonly ruleset: TournamentRuleset;
  currentRoundIndex: number;
  completedRounds: number;
  roundRecorded: boolean;
  standings: TournamentDriverStanding[];
  lastRoundResults: RoundDriverResult[];
  readonly roundHistory: RoundDriverResult[][];
}

function getBestRoundRank(s: Readonly<TournamentDriverStanding>): number {
  if (s.roundRanks.length === 0) return Infinity;
  let best = s.roundRanks[0];
  for (let i = 1; i < s.roundRanks.length; i++) {
    if (s.roundRanks[i] < best) best = s.roundRanks[i];
  }
  return best;
}

export function sortTournamentStandings(
  standings: TournamentDriverStanding[],
): TournamentDriverStanding[] {
  standings.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (b.podiums !== a.podiums) return b.podiums - a.podiums;
    const bestA = getBestRoundRank(a);
    const bestB = getBestRoundRank(b);
    if (bestA !== bestB) return bestA - bestB;
    if (a.totalRaceTime !== b.totalRaceTime) return a.totalRaceTime - b.totalRaceTime;
    if (a.isPlayer !== b.isPlayer) return a.isPlayer ? -1 : 1;
    return a.characterId.localeCompare(b.characterId);
  });
  return standings;
}

export function createTournamentState(
  playerCharacter: CharacterId,
  ruleset: TournamentRuleset,
): TournamentState {
  const initialLineup = buildSoloLineup(playerCharacter);
  const standings: TournamentDriverStanding[] = initialLineup.map((cid) => {
    const profile = RACER_BY_CHARACTER_ID[cid];
    return {
      characterId: cid,
      name: profile.name,
      colorHex: profile.colorHex,
      isPlayer: cid === playerCharacter,
      points: 0,
      lastRoundPoints: 0,
      lastRoundRank: null,
      lastRoundTime: null,
      gotFastestLapThisRound: false,
      wins: 0,
      podiums: 0,
      fastestLaps: 0,
      totalRaceTime: 0,
      roundRanks: [],
    };
  });

  return {
    playerCharacter,
    ruleset,
    currentRoundIndex: 0,
    completedRounds: 0,
    roundRecorded: false,
    standings,
    lastRoundResults: [],
    roundHistory: [],
  };
}

export function getCurrentTournamentTrack(
  tState: Readonly<TournamentState>,
): TournamentRoundSpec {
  const idx = Math.max(
    0,
    Math.min(TOURNAMENT_CALENDAR.length - 1, tState.currentRoundIndex),
  );
  return TOURNAMENT_CALENDAR[idx];
}

export function getNextRoundGridOrder(
  tState: Readonly<TournamentState>,
): CharacterId[] {
  return tState.standings.map((s) => s.characterId);
}

export function recordRoundResult(
  tState: TournamentState,
  raceState: Readonly<RaceState>,
): RoundDriverResult[] {
  if (tState.roundRecorded) {
    return tState.lastRoundResults;
  }

  const snap = snapshotRoundStandings(raceState);
  const results: RoundDriverResult[] = snap.map((entry) => {
    const basePoints = F1_POINTS_TABLE[entry.rank - 1] ?? 0;
    const fastestLapPoints = entry.gotFastestLap ? FASTEST_LAP_BONUS : 0;
    const pointsEarned = basePoints + fastestLapPoints;

    const driver = tState.standings.find((d) => d.characterId === entry.characterId);
    if (driver) {
      driver.points += pointsEarned;
      driver.lastRoundPoints = pointsEarned;
      driver.lastRoundRank = entry.rank;
      driver.lastRoundTime = entry.finishTime;
      driver.gotFastestLapThisRound = entry.gotFastestLap;
      if (entry.rank === 1) driver.wins += 1;
      if (entry.rank <= 3) driver.podiums += 1;
      if (entry.gotFastestLap) driver.fastestLaps += 1;
      driver.totalRaceTime += entry.finishTime;
      driver.roundRanks.push(entry.rank);
    }

    return {
      ...entry,
      basePoints,
      fastestLapPoints,
      pointsEarned,
    };
  });

  sortTournamentStandings(tState.standings);
  tState.lastRoundResults = results;
  tState.roundHistory.push(results);
  tState.roundRecorded = true;
  tState.completedRounds = Math.min(
    TOURNAMENT_CALENDAR.length,
    tState.currentRoundIndex + 1,
  );
  return results;
}

export function advanceToNextRound(tState: TournamentState): boolean {
  if (tState.currentRoundIndex + 1 >= TOURNAMENT_CALENDAR.length) {
    return false;
  }
  tState.currentRoundIndex += 1;
  tState.roundRecorded = false;
  return true;
}

export function isTournamentComplete(tState: Readonly<TournamentState>): boolean {
  return tState.completedRounds >= TOURNAMENT_CALENDAR.length;
}

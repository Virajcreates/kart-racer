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
export const F1_ONLINE_POINTS_TABLE: readonly number[] = [25, 18, 15, 12];
export const FASTEST_LAP_BONUS = 1;

export interface TournamentRosterEntry {
  readonly seatIndex: number;
  readonly characterId: CharacterId;
  readonly displayName: string;
  readonly isBot: boolean;
  readonly isLocalPlayer: boolean;
}

export interface TournamentDriverStanding {
  readonly seatIndex: number;
  readonly racerId: CharacterId;
  readonly characterId: CharacterId;
  name: string;
  readonly colorHex: number;
  isPlayer: boolean;
  isBot: boolean;
  points: number;
  lastRoundPoints: number;
  lastRoundRank: number | null;
  lastRoundTime: number | null;
  lastRoundDnf: boolean;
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

export interface TournamentStandingWire {
  readonly seat: number;
  readonly cid: CharacterId;
  readonly name: string;
  readonly isBot: boolean;
  readonly pts: number;
  readonly lastPts: number;
  readonly lastRank: number | null;
  readonly lastTime: number | null;
  readonly lastDnf?: boolean;
  readonly gotFl: boolean;
  readonly wins: number;
  readonly podiums: number;
  readonly flCount: number;
  readonly totalTime: number;
  readonly roundRanks: number[];
}

export interface TournamentLastRoundWire {
  readonly slot: number;
  readonly cid: CharacterId;
  readonly name: string;
  readonly rank: number;
  readonly finished: boolean;
  readonly dnf: boolean;
  readonly finishTime: number;
  readonly gotFl: boolean;
  readonly pts: number;
}

export interface TournamentRoundView {
  readonly roundResults: RoundDriverResult[];
  readonly standings: TournamentDriverStanding[];
}

export interface TournamentSnapshot {
  readonly ruleset: TournamentRuleset;
  readonly roundIndex: number;
  readonly completedRounds: number;
  readonly roundRecorded: boolean;
  readonly recordedRoundIndex: number;
  readonly isComplete: boolean;
  readonly standings: TournamentStandingWire[];
  readonly lastRoundResults: TournamentLastRoundWire[];
}

export interface TournamentState {
  readonly playerCharacter: CharacterId;
  readonly ruleset: TournamentRuleset;
  readonly isOnline: boolean;
  currentRoundIndex: number;
  completedRounds: number;
  roundRecorded: boolean;
  recordedRoundIndex: number;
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

export function getPointsTableForGridSize(gridSize: number): readonly number[] {
  return gridSize <= 4 ? F1_ONLINE_POINTS_TABLE : F1_POINTS_TABLE;
}

export function createTournamentState(
  playerCharacter: CharacterId,
  ruleset: TournamentRuleset,
  rosterOverride?: readonly TournamentRosterEntry[],
  isOnline = Boolean(rosterOverride && rosterOverride.length <= 4),
): TournamentState {
  const roster: readonly TournamentRosterEntry[] =
    rosterOverride && rosterOverride.length > 0
      ? rosterOverride
      : buildSoloLineup(playerCharacter).map((cid, idx) => {
          const profile = RACER_BY_CHARACTER_ID[cid];
          const isLocalPlayer = cid === playerCharacter;
          return {
            seatIndex: idx,
            characterId: cid,
            displayName: profile.name,
            isBot: !isLocalPlayer,
            isLocalPlayer,
          };
        });

  const standings: TournamentDriverStanding[] = roster.map((entry) => {
    const profile = RACER_BY_CHARACTER_ID[entry.characterId];
    return {
      seatIndex: entry.seatIndex,
      racerId: entry.characterId,
      characterId: entry.characterId,
      name: entry.displayName,
      colorHex: profile.colorHex,
      isPlayer: entry.isLocalPlayer,
      isBot: entry.isBot,
      points: 0,
      lastRoundPoints: 0,
      lastRoundRank: null,
      lastRoundTime: null,
      lastRoundDnf: false,
      gotFastestLapThisRound: false,
      wins: 0,
      podiums: 0,
      fastestLaps: 0,
      totalRaceTime: 0,
      roundRanks: [],
    };
  });

  const localEntry = roster.find((e) => e.isLocalPlayer);
  return {
    playerCharacter: localEntry?.characterId ?? playerCharacter,
    ruleset,
    isOnline,
    currentRoundIndex: 0,
    completedRounds: 0,
    roundRecorded: false,
    recordedRoundIndex: -1,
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
  return tState.standings.map((s) => s.racerId);
}

export function getNextRoundGridSlotOrder(
  tState: Readonly<TournamentState>,
): number[] {
  return tState.standings.map((s) => s.seatIndex);
}

export function markTournamentSeatDisconnected(
  tState: TournamentState,
  seatOrRacerId: number | CharacterId,
  botDisplayName?: string,
): void {
  const standing =
    typeof seatOrRacerId === 'string'
      ? tState.standings.find((d) => d.racerId === seatOrRacerId)
      : tState.standings.find((d) => d.seatIndex === seatOrRacerId);
  if (!standing) return;
  standing.isBot = true;
  standing.isPlayer = false;
  if (botDisplayName && botDisplayName.trim()) {
    standing.name = botDisplayName.trim();
  } else if (!standing.name.includes('(Bot)')) {
    const profileName = RACER_BY_CHARACTER_ID[standing.racerId]?.name ?? standing.name;
    standing.name = `${profileName} (Bot)`;
  }
}

function evaluateRoundAgainstStandings(
  targetStandings: TournamentDriverStanding[],
  raceState: Readonly<RaceState>,
  playerCharacter: CharacterId,
): TournamentRoundView {
  const snap = snapshotRoundStandings(raceState);
  const pointsTable = getPointsTableForGridSize(targetStandings.length);

  // Key strictly by canonical racerId so grid reordering between rounds never misaligns drivers
  const standingByRacerId = new Map<CharacterId, TournamentDriverStanding>();
  for (const d of targetStandings) {
    standingByRacerId.set(d.racerId, d);
  }

  const results: RoundDriverResult[] = snap.map((entry) => {
    const racerId: CharacterId = entry.racerId ?? entry.characterId;
    const basePoints = pointsTable[entry.rank - 1] ?? 0;
    const fastestLapPoints = entry.gotFastestLap ? FASTEST_LAP_BONUS : 0;
    const pointsEarned = basePoints + fastestLapPoints;

    const driver = standingByRacerId.get(racerId);
    if (driver) {
      const safeFinishTime = Number.isFinite(entry.finishTime) ? entry.finishTime : 0;
      driver.points += pointsEarned;
      driver.lastRoundPoints = pointsEarned;
      driver.lastRoundRank = entry.rank;
      driver.lastRoundTime = entry.dnf ? null : safeFinishTime;
      driver.lastRoundDnf = entry.dnf;
      driver.gotFastestLapThisRound = entry.gotFastestLap;
      if (entry.rank === 1) driver.wins += 1;
      if (entry.rank <= 3) driver.podiums += 1;
      if (entry.gotFastestLap) driver.fastestLaps += 1;
      driver.totalRaceTime += safeFinishTime;
      driver.roundRanks.push(entry.rank);
    }

    return {
      ...entry,
      racerId,
      characterId: racerId,
      name: driver ? driver.name : entry.name,
      isPlayer: driver ? driver.isPlayer : racerId === playerCharacter,
      basePoints,
      fastestLapPoints,
      pointsEarned,
    };
  });

  sortTournamentStandings(targetStandings);
  return {
    roundResults: results,
    standings: targetStandings,
  };
}

export function getTournamentRoundView(
  tState: Readonly<TournamentState>,
  raceState: Readonly<RaceState>,
): TournamentRoundView {
  if (tState.roundRecorded) {
    return {
      roundResults: tState.lastRoundResults,
      standings: tState.standings,
    };
  }
  const clonedStandings: TournamentDriverStanding[] = tState.standings.map((d) => ({
    ...d,
    roundRanks: [...d.roundRanks],
  }));
  return evaluateRoundAgainstStandings(
    clonedStandings,
    raceState,
    tState.playerCharacter,
  );
}

export function recordRoundResult(
  tState: TournamentState,
  raceState: Readonly<RaceState>,
): RoundDriverResult[] {
  if (
    tState.roundRecorded ||
    tState.recordedRoundIndex === tState.currentRoundIndex
  ) {
    return tState.lastRoundResults;
  }

  const { roundResults } = evaluateRoundAgainstStandings(
    tState.standings,
    raceState,
    tState.playerCharacter,
  );

  tState.lastRoundResults = roundResults;
  tState.roundHistory.push(roundResults);
  tState.roundRecorded = true;
  tState.recordedRoundIndex = tState.currentRoundIndex;
  tState.completedRounds = Math.min(
    TOURNAMENT_CALENDAR.length,
    tState.currentRoundIndex + 1,
  );
  return roundResults;
}

export function serializeTournamentSnapshot(
  tState: Readonly<TournamentState>,
): TournamentSnapshot {
  return {
    ruleset: tState.ruleset,
    roundIndex: tState.currentRoundIndex,
    completedRounds: tState.completedRounds,
    roundRecorded: tState.roundRecorded,
    recordedRoundIndex: tState.recordedRoundIndex,
    isComplete: isTournamentComplete(tState),
    standings: tState.standings.map((s) => ({
      seat: s.seatIndex,
      cid: s.characterId,
      name: s.name,
      isBot: s.isBot,
      pts: s.points,
      lastPts: s.lastRoundPoints,
      lastRank: s.lastRoundRank,
      lastTime: s.lastRoundTime !== null ? Number(s.lastRoundTime.toFixed(3)) : null,
      lastDnf: s.lastRoundDnf,
      gotFl: s.gotFastestLapThisRound,
      wins: s.wins,
      podiums: s.podiums,
      flCount: s.fastestLaps,
      totalTime: Number(s.totalRaceTime.toFixed(3)),
      roundRanks: [...s.roundRanks],
    })),
    lastRoundResults: tState.lastRoundResults.map((r) => ({
      slot: r.slot,
      cid: r.characterId,
      name: r.name,
      rank: r.rank,
      finished: r.finished,
      dnf: r.dnf,
      finishTime: Number(r.finishTime.toFixed(3)),
      gotFl: r.gotFastestLap,
      pts: r.pointsEarned,
    })),
  };
}

export function applyTournamentSnapshot(
  snap: Readonly<TournamentSnapshot>,
  localPlayer: CharacterId | number,
  isOnline = true,
): TournamentState {
  const localRacerId: CharacterId =
    typeof localPlayer === 'string'
      ? localPlayer
      : (snap.standings.find((w) => w.seat === localPlayer)?.cid ??
        snap.standings[0]?.cid ??
        'apex');

  const standings: TournamentDriverStanding[] = snap.standings.map((w) => {
    const profile = RACER_BY_CHARACTER_ID[w.cid];
    return {
      seatIndex: w.seat,
      racerId: w.cid,
      characterId: w.cid,
      name: w.name,
      colorHex: profile.colorHex,
      isPlayer: w.cid === localRacerId,
      isBot: w.isBot,
      points: w.pts,
      lastRoundPoints: w.lastPts,
      lastRoundRank: w.lastRank,
      lastRoundTime: w.lastTime,
      lastRoundDnf: Boolean(w.lastDnf),
      gotFastestLapThisRound: w.gotFl,
      wins: w.wins,
      podiums: w.podiums,
      fastestLaps: w.flCount,
      totalRaceTime: w.totalTime,
      roundRanks: [...w.roundRanks],
    };
  });

  const pointsTable = getPointsTableForGridSize(standings.length);
  const lastRoundResults: RoundDriverResult[] = snap.lastRoundResults.map((r) => {
    const basePoints = pointsTable[r.rank - 1] ?? 0;
    const fastestLapPoints = r.gotFl ? FASTEST_LAP_BONUS : 0;
    return {
      slot: r.slot,
      racerId: r.cid,
      characterId: r.cid,
      name: r.name,
      isPlayer: r.cid === localRacerId,
      rank: r.rank,
      finished: r.finished,
      dnf: r.dnf,
      finishTime: r.finishTime,
      bestLapTime: null,
      gotFastestLap: r.gotFl,
      basePoints,
      fastestLapPoints,
      pointsEarned: r.pts,
    };
  });

  return {
    playerCharacter: localRacerId,
    ruleset: snap.ruleset,
    isOnline,
    currentRoundIndex: snap.roundIndex,
    completedRounds: snap.completedRounds,
    roundRecorded: snap.roundRecorded,
    recordedRoundIndex: snap.recordedRoundIndex,
    standings,
    lastRoundResults,
    roundHistory: [],
  };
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

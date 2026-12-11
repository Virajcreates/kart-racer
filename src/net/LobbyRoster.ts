import {
  characterIdFromRacerId,
  RACER_BY_CHARACTER_ID,
  RACER_ROSTER,
  type CharacterId,
  type LineupTuple,
} from '../config/raceConfig.ts';
import type {
  MatchSeat,
  MatchSlotAssignment,
  MatchState,
  PlayerLobbyState,
} from './Protocol.ts';
import type { TournamentRosterEntry } from '../sim/TournamentSim.ts';

export interface LobbyClaimOverride {
  readonly userId: string;
  readonly characterId: CharacterId;
  readonly name?: string;
}

export interface ReconciledLobbyResult {
  readonly seats: MatchSeat[];
  readonly slots: MatchSlotAssignment[];
  readonly lineup: LineupTuple;
  readonly claimAccepted: boolean;
}

export function reconcileHostLobbySeats(params: {
  readonly players: Readonly<Record<string, PlayerLobbyState>>;
  readonly hostUserId: string;
  readonly prevSeats?: readonly MatchSeat[];
  readonly prevSlots?: readonly MatchSlotAssignment[];
  readonly claimOverride?: LobbyClaimOverride;
}): ReconciledLobbyResult {
  const { players, hostUserId, prevSeats, prevSlots, claimOverride } = params;

  const humanMap = new Map<string, { name: string; preferredChar?: CharacterId }>();
  for (const [uid, p] of Object.entries(players)) {
    humanMap.set(uid, {
      name: p.name,
      preferredChar: p.characterId,
    });
  }
  if (claimOverride) {
    const existing = humanMap.get(claimOverride.userId);
    humanMap.set(claimOverride.userId, {
      name: claimOverride.name?.trim() || existing?.name || 'Racer',
      preferredChar: existing?.preferredChar,
    });
  }

  const orderedSeats: Array<{
    slot: number;
    userId: string | null;
    name: string;
    characterId: CharacterId;
    isHost: boolean;
    connected: boolean;
  } | null> = [null, null, null, null];

  const takenChars = new Set<CharacterId>();
  const assignedUsers = new Set<string>();

  const pickFreeChar = (preferred?: CharacterId): CharacterId => {
    if (preferred && preferred in RACER_BY_CHARACTER_ID && !takenChars.has(preferred)) {
      return preferred;
    }
    for (const r of RACER_ROSTER) {
      if (!takenChars.has(r.characterId)) {
        return r.characterId;
      }
    }
    return 'apex';
  };

  // Seed existing connected humans cleanly, keeping previous seat positions.
  // If a claimOverride matches a user, defer locking their final character until we check uniqueness.
  const seedFromPrev = (
    slot: number,
    uid: string | null,
    prevChar: CharacterId | undefined,
  ): void => {
    if (!uid || assignedUsers.has(uid) || !humanMap.has(uid)) return;
    const seatIdx =
      slot >= 0 && slot < 4 && !orderedSeats[slot]
        ? slot
        : orderedSeats.findIndex((s) => s === null);
    if (seatIdx === -1) return;
    const meta = humanMap.get(uid)!;
    const cid = pickFreeChar(prevChar ?? meta.preferredChar);
    takenChars.add(cid);
    orderedSeats[seatIdx] = {
      slot: seatIdx,
      userId: uid,
      name: meta.name,
      characterId: cid,
      isHost: uid === hostUserId,
      connected: true,
    };
    assignedUsers.add(uid);
  };

  if (prevSeats && prevSeats.length > 0) {
    for (const s of prevSeats) {
      if (s.connected && s.userId) {
        seedFromPrev(s.slot, s.userId, s.characterId);
      }
    }
  } else if (prevSlots && prevSlots.length > 0) {
    for (const s of prevSlots) {
      if (!s.isBot && s.userId) {
        seedFromPrev(
          s.slot,
          s.userId,
          s.characterId ?? characterIdFromRacerId(s.racerId),
        );
      }
    }
  }

  // Ensure Host is seated if present, then remaining connected humans
  if (humanMap.has(hostUserId) && !assignedUsers.has(hostUserId)) {
    seedFromPrev(0, hostUserId, humanMap.get(hostUserId)?.preferredChar);
  }
  for (const [uid, meta] of humanMap.entries()) {
    if (assignedUsers.has(uid)) continue;
    const preferredSeat = players[uid]?.slot ?? -1;
    seedFromPrev(preferredSeat, uid, meta.preferredChar);
  }

  // Apply explicit claimOverride atomically:
  // If desired character is free (not held by any OTHER connected human), switch to it!
  let claimAccepted = true;
  if (claimOverride) {
    const targetSeatIdx = orderedSeats.findIndex(
      (s) => s !== null && s.connected && s.userId === claimOverride.userId,
    );
    const holderOfDesired = orderedSeats.find(
      (s) =>
        s !== null &&
        s.connected &&
        s.characterId === claimOverride.characterId &&
        s.userId !== claimOverride.userId,
    );
    if (
      targetSeatIdx !== -1 &&
      !holderOfDesired &&
      claimOverride.characterId in RACER_BY_CHARACTER_ID
    ) {
      const seat = orderedSeats[targetSeatIdx]!;
      takenChars.delete(seat.characterId);
      seat.characterId = claimOverride.characterId;
      if (claimOverride.name?.trim()) {
        seat.name = claimOverride.name.trim();
      }
      takenChars.add(claimOverride.characterId);
    } else if (holderOfDesired) {
      claimAccepted = false;
    }
  }

  // Fill any empty seats with AI Bots using remaining free characters from the 5-racer roster
  const seats: MatchSeat[] = [];
  const slots: MatchSlotAssignment[] = [];
  for (let idx = 0; idx < 4; idx++) {
    const existing = orderedSeats[idx];
    if (existing) {
      const profile = RACER_BY_CHARACTER_ID[existing.characterId];
      seats.push({
        slot: idx,
        characterId: existing.characterId,
        userId: existing.userId,
        name: existing.name,
        isHost: existing.isHost,
        connected: true,
      });
      slots.push({
        slot: idx,
        characterId: existing.characterId,
        racerId: profile.id,
        userId: existing.userId,
        displayName: existing.name,
        isBot: false,
      });
    } else {
      const prevBotChar =
        prevSeats?.[idx] && !prevSeats[idx].connected
          ? prevSeats[idx].characterId
          : prevSlots?.[idx]?.isBot
            ? (prevSlots[idx].characterId ?? characterIdFromRacerId(prevSlots[idx].racerId))
            : undefined;
      const botChar = pickFreeChar(prevBotChar);
      takenChars.add(botChar);
      const profile = RACER_BY_CHARACTER_ID[botChar];
      const botName = `${profile.name} (Bot)`;
      seats.push({
        slot: idx,
        characterId: botChar,
        userId: null,
        name: botName,
        isHost: false,
        connected: false,
      });
      slots.push({
        slot: idx,
        characterId: botChar,
        racerId: profile.id,
        userId: null,
        displayName: botName,
        isBot: true,
      });
    }
  }

  const lineup: LineupTuple = [
    seats[0].characterId,
    seats[1].characterId,
    seats[2].characterId,
    seats[3].characterId,
  ];
  return { seats, slots, lineup, claimAccepted };
}

export function buildTournamentRosterFromSeats(
  seats: readonly MatchSeat[],
  localUserId: string,
): TournamentRosterEntry[] {
  return seats.map((seat) => ({
    seatIndex: seat.slot,
    characterId: seat.characterId,
    displayName: seat.name,
    isBot: !seat.connected || !seat.userId,
    isLocalPlayer: Boolean(seat.connected && seat.userId === localUserId),
  }));
}

export function canAcceptUserInMatch(
  match: Readonly<MatchState> | null | undefined,
  userId: string,
): boolean {
  if (!match) return true;
  const inTournamentSeason =
    match.matchMode === 'tournament' &&
    (match.phase !== 'lobby' || Boolean(match.roundLoading) || Boolean(match.tournament));
  if (!inTournamentSeason) return true;
  if (match.hostUserId && match.hostUserId === userId) return true;
  return match.slots.some((s) => !s.isBot && s.userId === userId);
}

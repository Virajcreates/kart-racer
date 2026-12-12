import assert from 'node:assert/strict';
import {
  ALL_CHARACTERS,
  RACER_BY_CHARACTER_ID,
  TOTAL_LAPS,
  type CharacterId,
} from '../src/config/raceConfig.ts';
import { createTrack } from '../src/sim/TrackMath.ts';
import {
  createRaceState,
  getPlayerEntry,
  resetRace,
  type RaceState,
} from '../src/sim/RaceSim.ts';
import {
  advanceToNextRound,
  applyTournamentSnapshot,
  createTournamentState,
  F1_ONLINE_POINTS_TABLE,
  F1_POINTS_TABLE,
  FASTEST_LAP_BONUS,
  getCurrentTournamentTrack,
  getNextRoundGridOrder,
  getNextRoundGridSlotOrder,
  getTournamentRoundView,
  isTournamentComplete,
  markTournamentSeatDisconnected,
  recordRoundResult,
  serializeTournamentSnapshot,
  type TournamentRosterEntry,
} from '../src/sim/TournamentSim.ts';

function applySimulatedRoundOutcomes(
  raceState: RaceState,
  orderedFinishers: readonly CharacterId[],
  fastestLapRacerId: CharacterId,
  baseFinishTime: number,
): void {
  const rankMap = new Map<CharacterId, number>();
  orderedFinishers.forEach((cid, idx) => rankMap.set(cid, idx + 1));

  let bestLapMin = Infinity;
  let bestLapSlot: number | null = null;

  raceState.phase = 'finished';
  raceState.raceElapsed = baseFinishTime + 12.0;

  for (let i = 0; i < raceState.racers.length; i++) {
    const r = raceState.racers[i];
    const cid = r.profile.characterId;
    const rank = rankMap.get(cid) ?? orderedFinishers.length;
    const isFl = cid === fastestLapRacerId;
    const lapTime = isFl ? 31.15 : 33.4 + rank * 0.45;
    r.completedLaps = TOTAL_LAPS;
    r.currentLap = TOTAL_LAPS;
    r.finished = true;
    r.dnf = false;
    r.finishTime = baseFinishTime + rank * 1.37;
    r.rank = rank;
    r.bestLapTime = lapTime;
    r.lastLapTime = lapTime;

    if (lapTime < bestLapMin) {
      bestLapMin = lapTime;
      bestLapSlot = i;
    }
  }

  raceState.finishedCount = raceState.racers.length;
  raceState.fastestLapTime = bestLapMin;
  raceState.fastestLapSlot = bestLapSlot;
  raceState.fastestLapRacerId = fastestLapRacerId;
}

function testSoloPureGpVex(): void {
  const playerChar: CharacterId = 'vex';
  const tState = createTournamentState(playerChar, 'no_skills');
  assert.equal(tState.playerCharacter, 'vex');
  assert.equal(tState.ruleset, 'no_skills');
  assert.equal(tState.standings.length, 5);

  const initialTrack = createTrack(getCurrentTournamentTrack(tState).trackId);
  const raceState = createRaceState(initialTrack, 0, getNextRoundGridOrder(tState), {
    skillsEnabled: false,
  });

  // Deliberately shuffle finishes and fastest laps across all 5 rounds
  const roundFinishOrders: readonly (readonly CharacterId[])[] = [
    ['kaze', 'nova', 'vex', 'apex', 'aegis'],
    ['vex', 'aegis', 'kaze', 'apex', 'nova'],
    ['apex', 'kaze', 'nova', 'aegis', 'vex'],
    ['nova', 'vex', 'apex', 'kaze', 'aegis'],
    ['aegis', 'apex', 'vex', 'nova', 'kaze'],
  ];
  const roundFastestLaps: readonly CharacterId[] = [
    'nova',
    'vex',
    'aegis',
    'kaze',
    'apex',
  ];

  const expectedTotals = new Map<CharacterId, number>(
    ALL_CHARACTERS.map((cid) => [cid, 0]),
  );
  const expectedWins = new Map<CharacterId, number>(
    ALL_CHARACTERS.map((cid) => [cid, 0]),
  );
  const expectedPodiums = new Map<CharacterId, number>(
    ALL_CHARACTERS.map((cid) => [cid, 0]),
  );
  const expectedFls = new Map<CharacterId, number>(
    ALL_CHARACTERS.map((cid) => [cid, 0]),
  );
  const expectedRoundPositions = new Map<CharacterId, number[]>(
    ALL_CHARACTERS.map((cid) => [cid, []]),
  );

  for (let roundIdx = 0; roundIdx < 5; roundIdx++) {
    const roundSpec = getCurrentTournamentTrack(tState);
    const roundTrack =
      roundSpec.trackId === raceState.track.id
        ? raceState.track
        : createTrack(roundSpec.trackId);

    const gridOrder = getNextRoundGridOrder(tState);
    assert.equal(new Set(gridOrder).size, 5, `Grid order must preserve all 5 unique racerIds on round ${roundIdx + 1}`);
    const playerSlot = gridOrder.indexOf(playerChar);
    assert.ok(playerSlot >= 0, 'VEX must exist in gridOrder');

    resetRace(raceState, playerSlot, roundTrack, gridOrder, {
      skillsEnabled: false,
      gridOrder,
    });
    assert.equal(getPlayerEntry(raceState).profile.characterId, 'vex');
    assert.equal(raceState.skillsEnabled, false);

    const finishOrder = roundFinishOrders[roundIdx];
    const flWinner = roundFastestLaps[roundIdx];
    applySimulatedRoundOutcomes(raceState, finishOrder, flWinner, 98 + roundIdx * 5);

    // 1) Check live preview (before recordRoundResult commits) uses exact racerId matching
    const preview = getTournamentRoundView(tState, raceState);
    for (const cid of ALL_CHARACTERS) {
      const rr = preview.roundResults.find((r) => r.racerId === cid);
      const st = preview.standings.find((s) => s.racerId === cid);
      assert.ok(rr, `Missing preview roundResult for ${cid}`);
      assert.ok(st, `Missing preview standing for ${cid}`);
      assert.equal(st.lastRoundPoints, rr.pointsEarned);
      assert.equal(st.roundRanks[roundIdx], rr.rank);
      assert.equal(st.isPlayer, cid === 'vex');
      assert.equal(rr.isPlayer, cid === 'vex');
    }

    // 2) Commit round result and verify every invariant
    const committed = recordRoundResult(tState, raceState);
    for (let rankIdx = 0; rankIdx < finishOrder.length; rankIdx++) {
      const cid = finishOrder[rankIdx];
      const expectedRank = rankIdx + 1;
      const expectedPts =
        F1_POINTS_TABLE[rankIdx] + (cid === flWinner ? FASTEST_LAP_BONUS : 0);
      expectedTotals.set(cid, (expectedTotals.get(cid) ?? 0) + expectedPts);
      if (expectedRank === 1) expectedWins.set(cid, (expectedWins.get(cid) ?? 0) + 1);
      if (expectedRank <= 3) {
        expectedPodiums.set(cid, (expectedPodiums.get(cid) ?? 0) + 1);
      }
      if (cid === flWinner) expectedFls.set(cid, (expectedFls.get(cid) ?? 0) + 1);
      expectedRoundPositions.get(cid)!.push(expectedRank);

      const rr = committed.find((r) => r.racerId === cid);
      const st = tState.standings.find((s) => s.racerId === cid);
      assert.ok(rr, `Missing committed roundResult for ${cid}`);
      assert.ok(st, `Missing standing for ${cid}`);

      assert.equal(rr.rank, expectedRank, `${cid} rank mismatch in round ${roundIdx + 1}`);
      assert.equal(rr.pointsEarned, expectedPts, `${cid} pointsEarned mismatch in round ${roundIdx + 1}`);
      assert.equal(st.lastRoundPoints, rr.pointsEarned, `${cid} standing.lastDelta !== roundResult.points`);
      assert.equal(st.roundRanks[roundIdx], rr.rank, `${cid} standing.roundPositions[${roundIdx}] !== roundResult.position`);
      assert.deepEqual(st.roundRanks, expectedRoundPositions.get(cid));
      assert.equal(st.points, expectedTotals.get(cid), `${cid} standing.totalPoints !== sum of round points`);
      assert.equal(st.wins, expectedWins.get(cid), `${cid} wins mismatch`);
      assert.equal(st.podiums, expectedPodiums.get(cid), `${cid} podiums mismatch`);
      assert.equal(st.fastestLaps, expectedFls.get(cid), `${cid} fastestLaps mismatch`);
      assert.equal(st.gotFastestLapThisRound, cid === flWinner);
      assert.equal(st.isPlayer, cid === 'vex', `${cid} standing.isPlayer mutated!`);
      assert.equal(rr.isPlayer, cid === 'vex', `${cid} roundResult.isPlayer mutated!`);
    }

    if (roundIdx < 4) {
      assert.equal(advanceToNextRound(tState), true);
    } else {
      assert.equal(isTournamentComplete(tState), true);
    }
  }
}

function testSoloCombatGpAndOnlineSnapshot(): void {
  // 1) Combat GP quick sanity with Apex
  const combat = createTournamentState('apex', 'skills');
  assert.equal(combat.ruleset, 'skills');
  const t0 = createTrack('sunset_circuit');
  const combatRace = createRaceState(t0, 0, getNextRoundGridOrder(combat), {
    skillsEnabled: true,
  });
  applySimulatedRoundOutcomes(
    combatRace,
    ['vex', 'kaze', 'apex', 'nova', 'aegis'],
    'apex',
    95,
  );
  recordRoundResult(combat, combatRace);
  assert.equal(combat.standings.find((s) => s.racerId === 'apex')?.points, 15 + 1);
  assert.equal(combat.standings.find((s) => s.racerId === 'vex')?.points, 25);

  // 2) Online 4-kart championship where Guest is 'vex' at seatIndex = 2
  const onlineRoster: TournamentRosterEntry[] = [
    { seatIndex: 0, characterId: 'kaze', displayName: 'HostKaze', isBot: false, isLocalPlayer: false },
    { seatIndex: 1, characterId: 'nova', displayName: 'Nova (Bot)', isBot: true, isLocalPlayer: false },
    { seatIndex: 2, characterId: 'vex', displayName: 'GuestVex', isBot: false, isLocalPlayer: true },
    { seatIndex: 3, characterId: 'aegis', displayName: 'Aegis (Bot)', isBot: true, isLocalPlayer: false },
  ];
  const onlineHost = createTournamentState('kaze', 'no_skills', onlineRoster, true);
  const lineup4: CharacterId[] = ['kaze', 'nova', 'vex', 'aegis'];
  const onlineRace = createRaceState(t0, 0, lineup4, {
    skillsEnabled: false,
    gridOrderSlots: [0, 1, 2, 3],
  });

  const round1Order: CharacterId[] = ['vex', 'aegis', 'nova', 'kaze'];
  applySimulatedRoundOutcomes(onlineRace, round1Order, 'aegis', 90);
  recordRoundResult(onlineHost, onlineRace);

  // Round 2 uses gridOrderSlots from standings (P1..P4) while keeping lineup4 fixed
  advanceToNextRound(onlineHost);
  const gridSlots = getNextRoundGridSlotOrder(onlineHost);
  const t1 = createTrack(getCurrentTournamentTrack(onlineHost).trackId);
  resetRace(onlineRace, 0, t1, lineup4, {
    skillsEnabled: false,
    gridOrderSlots: gridSlots,
  });
  const round2Order: CharacterId[] = ['aegis', 'vex', 'kaze', 'nova'];
  applySimulatedRoundOutcomes(onlineRace, round2Order, 'vex', 92);
  recordRoundResult(onlineHost, onlineRace);

  const wireSnap = serializeTournamentSnapshot(onlineHost);
  const guestView = applyTournamentSnapshot(wireSnap, 'vex', true);
  assert.equal(guestView.playerCharacter, 'vex');
  const vexStanding = guestView.standings.find((s) => s.racerId === 'vex')!;
  const vexRound = guestView.lastRoundResults.find((r) => r.racerId === 'vex')!;
  assert.equal(vexStanding.isPlayer, true);
  assert.equal(vexRound.isPlayer, true);
  assert.equal(vexStanding.points, F1_ONLINE_POINTS_TABLE[0] + F1_ONLINE_POINTS_TABLE[1] + 1);
  assert.equal(vexStanding.lastRoundPoints, F1_ONLINE_POINTS_TABLE[1] + 1);
  assert.deepEqual(vexStanding.roundRanks, [1, 2]);
  for (const s of guestView.standings) {
    assert.equal(s.isPlayer, s.racerId === 'vex');
  }

  // Test disconnect handoff by canonical racerId
  markTournamentSeatDisconnected(onlineHost, 'nova', `${RACER_BY_CHARACTER_ID.nova.name} (Bot)`);
  assert.equal(onlineHost.standings.find((s) => s.racerId === 'nova')?.isBot, true);
}

testSoloPureGpVex();
testSoloCombatGpAndOnlineSnapshot();
console.log('PASS: 5-round Solo Pure GP (VEX), Combat GP, and Online 4-kart F1 standings all match strictly by canonical racerId.');

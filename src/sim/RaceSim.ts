import {
  COUNTDOWN_DURATION,
  DEFAULT_LINEUP,
  GO_BANNER_DURATION,
  normalizeLineup,
  RACER_BY_CHARACTER_ID,
  RACER_ROSTER,
  TOTAL_LAPS,
  type CharacterId,
  type LineupTuple,
  type RacerProfile,
} from '../config/raceConfig.ts';
import {
  RACE_START_SKILL_LOCK_SECONDS,
  SKILLS_BY_ID,
} from '../config/skills.ts';
import { DEFAULT_VEHICLE_TUNING } from '../config/vehicleTuning.ts';
import {
  computeBotInput,
  createBotAIState,
  type BotAIState,
} from './BotAI.ts';
import {
  createKartState,
  forwardFromYaw,
  stepKart,
  type DriftTier,
  type KartInputFrame,
  type KartState,
} from './KartSim.ts';
import {
  clearSkillWorld,
  createSkillWorldState,
  stepSkills,
  tryActivateSkill,
  type SkillEvent,
  type SkillWorldState,
} from './SkillSystem.ts';
import {
  addVec3,
  dotVec3,
  queryClosestTrackPoint,
  scaleVec3,
  subVec3,
  type TrackData,
  type Vec3,
} from './TrackMath.ts';

export const ONLINE_FINISH_COUNTDOWN_SECONDS = 15.0;
export const SOLO_FINISH_COUNTDOWN_SECONDS = 25.0;

export type RacePhase = 'countdown' | 'racing' | 'finished';

export interface RacerEntry {
  readonly profile: RacerProfile;
  isBot: boolean;
  isRemoteHuman: boolean;
  remoteUserId: string | null;
  displayName: string;
  readonly kart: KartState;
  readonly aiState: BotAIState;
  lastCheckpointPos: Vec3;
  completedLaps: number;
  currentLap: number;
  nextCheckpoint: number;
  raceProgress: number;
  rank: number;
  finished: boolean;
  finishTime: number | null;
  dnf: boolean;
  currentLapStartTime: number;
  lastLapTime: number | null;
  bestLapTime: number | null;
}

export interface RaceState {
  track: TrackData;
  lineup: LineupTuple;
  readonly racers: RacerEntry[];
  readonly skillWorld: SkillWorldState;
  playerSlot: number;
  playerId: string;
  isOnlineMatch: boolean;
  skillsEnabled: boolean;
  phase: RacePhase;
  countdownTimer: number;
  goBannerTimer: number;
  raceElapsed: number;
  finishCountdown: number | null;
  finishedCount: number;
  fastestLapSlot: number | null;
  fastestLapRacerId: CharacterId | null;
  fastestLapTime: number | null;
}

export interface RaceCreateOptions {
  readonly skillsEnabled?: boolean;
  readonly gridOrder?: readonly CharacterId[];
  readonly gridOrderSlots?: readonly number[];
}

export interface RoundStandingEntry {
  readonly slot: number;
  readonly racerId: CharacterId;
  readonly characterId: CharacterId;
  readonly name: string;
  readonly isPlayer: boolean;
  readonly rank: number;
  readonly finished: boolean;
  readonly dnf: boolean;
  readonly finishTime: number;
  readonly bestLapTime: number | null;
  readonly gotFastestLap: boolean;
}

export interface OnlineSlotSpec {
  readonly slot: number;
  readonly characterId?: CharacterId;
  readonly isBot: boolean;
  readonly isRemoteHuman: boolean;
  readonly userId: string | null;
  readonly displayName: string;
}

export interface RemoteKartSnapshot {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly visualSlipYaw: number;
  readonly pitch: number;
  readonly roll: number;
  readonly hopOffset: number;
  readonly speed: number;
  readonly steer: number;
  readonly driftTier: DriftTier;
  readonly isDrifting: boolean;
  readonly boostTimer: number;
  readonly dashTimer: number;
  readonly shieldTimer: number;
  readonly spinoutTimer: number;
  readonly knockbackTimer: number;
  readonly spinoutVisualAngle: number;
}

const KART_COLLISION_RADIUS = 1.05;
const KART_BUMP_RESTITUTION = 0.35;

function computeRaceProgress(
  kart: Readonly<KartState>,
  completedLaps: number,
  nextCheckpoint: number,
): number {
  const t = kart.trackQuery.t;
  let lapFraction = t;
  if (nextCheckpoint === 1 && t > 0.78) {
    lapFraction = t - 1.0;
  }
  return completedLaps + lapFraction;
}

export function createRaceState(
  track: TrackData,
  playerSlot = 0,
  requestedLineup?: LineupTuple,
  options?: RaceCreateOptions,
): RaceState {
  const sourceLineup = options?.gridOrder ?? requestedLineup;
  const targetLen = sourceLineup ? Math.max(4, Math.min(5, sourceLineup.length)) : 4;
  const lineup = normalizeLineup(sourceLineup, DEFAULT_LINEUP, targetLen);
  const clampedSlot = Math.max(0, Math.min(lineup.length - 1, playerSlot));
  const skillsEnabled = options?.skillsEnabled ?? true;
  const racers: RacerEntry[] = lineup.map((characterId, idx) => {
    const profile = RACER_BY_CHARACTER_ID[characterId] ?? RACER_ROSTER[idx];
    const isBot = idx !== clampedSlot;
    const mappedGridIdx = options?.gridOrderSlots ? options.gridOrderSlots.indexOf(idx) : idx;
    const gridIdx = mappedGridIdx >= 0 ? mappedGridIdx : idx;
    const kart = createKartState(profile.id, track, gridIdx);
    const aiState = createBotAIState(profile.id, kart.trackQuery.s);
    return {
      profile,
      isBot,
      isRemoteHuman: false,
      remoteUserId: null,
      displayName: isBot ? `${profile.name} (Bot)` : profile.name,
      kart,
      aiState,
      lastCheckpointPos: { ...kart.pose.position },
      completedLaps: 0,
      currentLap: 1,
      nextCheckpoint: 1,
      raceProgress: computeRaceProgress(kart, 0, 1),
      rank: gridIdx + 1,
      finished: false,
      finishTime: null,
      dnf: false,
      currentLapStartTime: 0,
      lastLapTime: null,
      bestLapTime: null,
    };
  });

  const state: RaceState = {
    track,
    lineup,
    racers,
    skillWorld: createSkillWorldState(),
    playerSlot: clampedSlot,
    playerId: racers[clampedSlot].profile.id,
    isOnlineMatch: false,
    skillsEnabled,
    phase: 'countdown',
    countdownTimer: COUNTDOWN_DURATION,
    goBannerTimer: 0,
    raceElapsed: 0,
    finishCountdown: null,
    finishedCount: 0,
    fastestLapSlot: null,
    fastestLapRacerId: null,
    fastestLapTime: null,
  };

  updateRankings(state);
  return state;
}

export function configureOnlineSlots(
  state: RaceState,
  slots: readonly OnlineSlotSpec[],
  localSlot: number,
): void {
  const clamped = Math.max(0, Math.min(state.racers.length - 1, localSlot));
  state.isOnlineMatch = true;
  state.finishCountdown = null;
  state.playerSlot = clamped;
  state.playerId = state.racers[clamped].profile.id;

  for (const spec of slots) {
    const racer = state.racers[spec.slot];
    if (!racer) continue;
    racer.isBot = spec.isBot;
    racer.isRemoteHuman = spec.isRemoteHuman;
    racer.remoteUserId = spec.userId;
    racer.displayName = spec.displayName;
  }
}

export function handOffSlotToBot(state: RaceState, slot: number): void {
  const racer = state.racers[slot];
  if (!racer) return;
  racer.isBot = true;
  racer.isRemoteHuman = false;
  racer.remoteUserId = null;
  racer.displayName = `${racer.profile.name} (Bot)`;
  racer.aiState.lastProgressS = racer.kart.trackQuery.s;
  racer.aiState.stallTimer = 0;
  racer.aiState.recoveryTimer = 0;
}

export function applyRemoteKartSnapshot(
  racer: RacerEntry,
  track: TrackData,
  snap: RemoteKartSnapshot,
  dtHint = 1 / 20,
): void {
  const k = racer.kart;
  k.prevPose = {
    position: { ...k.pose.position },
    yaw: k.pose.yaw,
    visualSlipYaw: k.pose.visualSlipYaw,
    pitch: k.pose.pitch,
    roll: k.pose.roll,
    hopOffset: k.pose.hopOffset,
  };

  k.pose = {
    position: { x: snap.x, y: snap.y, z: snap.z },
    yaw: snap.yaw,
    visualSlipYaw: snap.visualSlipYaw,
    pitch: snap.pitch,
    roll: snap.roll,
    hopOffset: snap.hopOffset,
  };
  k.speed = snap.speed;
  k.velocity = scaleVec3(forwardFromYaw(snap.yaw), snap.speed);
  k.steerVisual = snap.steer;
  k.wheelSpin += (snap.speed * dtHint) / 0.28;
  k.driftTier = snap.driftTier;
  k.isDrifting = snap.isDrifting;
  k.boostTimer = snap.boostTimer;
  k.dashTimer = snap.dashTimer;
  if (snap.dashTimer > 0) {
    k.boostColorTier = 'dash';
  } else if (snap.boostTimer <= 0) {
    k.boostColorTier = 'none';
  } else if (k.boostColorTier === 'none' || k.boostColorTier === 'dash') {
    k.boostColorTier =
      snap.driftTier === 3 ? 'purple' : snap.driftTier === 2 ? 'orange' : 'blue';
  }
  k.shieldTimer = snap.shieldTimer;
  k.spinoutTimer = snap.spinoutTimer;
  k.knockbackTimer = snap.knockbackTimer;
  k.spinoutVisualAngle = snap.spinoutVisualAngle;
  k.trackQuery = queryClosestTrackPoint(track, k.pose.position, k.trackQuery.t);
  k.isOffRoad = track.hasOffRoadSlowdown ? k.trackQuery.isOffRoad : false;
}

export function resetRace(
  state: RaceState,
  nextPlayerSlot?: number,
  nextTrack?: TrackData,
  nextLineup?: LineupTuple,
  options?: RaceCreateOptions,
): void {
  if (nextTrack) {
    state.track = nextTrack;
  }
  const slot =
    nextPlayerSlot !== undefined ? nextPlayerSlot : state.playerSlot;
  const sourceLineup = options?.gridOrder ?? nextLineup;
  const lineup = sourceLineup
    ? normalizeLineup(sourceLineup, state.lineup, Math.max(4, Math.min(5, sourceLineup.length)))
    : state.lineup;
  const skillsEnabled = options?.skillsEnabled ?? true;
  const fresh = createRaceState(state.track, slot, lineup, {
    skillsEnabled,
    gridOrder: options?.gridOrder,
    gridOrderSlots: options?.gridOrderSlots,
  });
  state.lineup = fresh.lineup;
  state.playerSlot = fresh.playerSlot;
  state.playerId = fresh.playerId;
  state.isOnlineMatch = false;
  state.skillsEnabled = fresh.skillsEnabled;
  state.phase = fresh.phase;
  state.countdownTimer = fresh.countdownTimer;
  state.goBannerTimer = fresh.goBannerTimer;
  state.raceElapsed = 0;
  state.finishCountdown = null;
  state.finishedCount = 0;
  state.fastestLapSlot = null;
  state.fastestLapRacerId = null;
  state.fastestLapTime = null;
  clearSkillWorld(state.skillWorld);

  state.racers.splice(0, state.racers.length, ...fresh.racers);
}

export function consumeSkillEvents(state: RaceState): SkillEvent[] {
  if (state.skillWorld.events.length === 0) return [];
  return state.skillWorld.events.splice(0, state.skillWorld.events.length);
}

function checkCheckpointAdvance(
  entry: RacerEntry,
  prevPos: Vec3,
  currPos: Vec3,
  state: RaceState,
): void {
  if (entry.finished) return;

  const cps = state.track.checkpoints;
  const cp = cps[entry.nextCheckpoint];

  const prevDist = dotVec3(subVec3(prevPos, cp.center), cp.normal);
  const currDist = dotVec3(subVec3(currPos, cp.center), cp.normal);
  const latOffset = Math.abs(dotVec3(subVec3(currPos, cp.center), cp.right));
  const vertOffset = Math.abs(dotVec3(subVec3(currPos, cp.center), cp.up));

  if (prevDist < 0 && currDist >= 0 && latOffset <= cp.halfWidth + 4.0 && vertOffset <= 6.0) {
    if (entry.nextCheckpoint === 0) {
      const lapTime = Math.max(0.01, state.raceElapsed - entry.currentLapStartTime);
      entry.lastLapTime = lapTime;
      entry.currentLapStartTime = state.raceElapsed;
      if (entry.bestLapTime === null || lapTime < entry.bestLapTime) {
        entry.bestLapTime = lapTime;
      }
      const racerSlot = state.racers.indexOf(entry);
      if (state.fastestLapTime === null || lapTime < state.fastestLapTime) {
        state.fastestLapTime = lapTime;
        state.fastestLapSlot = racerSlot >= 0 ? racerSlot : null;
        state.fastestLapRacerId = entry.profile.characterId;
      }

      entry.completedLaps += 1;
      if (entry.completedLaps >= TOTAL_LAPS) {
        entry.finished = true;
        entry.dnf = false;
        entry.finishTime = state.raceElapsed;
        entry.raceProgress = TOTAL_LAPS;
        state.finishedCount += 1;
        entry.rank = state.finishedCount;
      } else {
        entry.currentLap = entry.completedLaps + 1;
        entry.nextCheckpoint = 1;
      }
    } else {
      entry.nextCheckpoint = (entry.nextCheckpoint + 1) % cps.length;
    }
  }
}

export function resolveKartCollisions(racers: readonly RacerEntry[]): void {
  const minDist = KART_COLLISION_RADIUS * 2;
  const minDistSq = minDist * minDist;
  const dashMult = SKILLS_BY_ID.turbo_dash.dashBumpMultiplier ?? 1.85;

  for (let i = 0; i < racers.length; i++) {
    for (let j = i + 1; j < racers.length; j++) {
      const a = racers[i].kart;
      const b = racers[j].kart;

      const dx = b.pose.position.x - a.pose.position.x;
      const dy = b.pose.position.y - a.pose.position.y;
      const dz = b.pose.position.z - a.pose.position.z;
      if (Math.abs(dy) > 2.8) continue;
      const distSq = dx * dx + dz * dz;

      if (distSq >= minDistSq) continue;

      const dist = Math.sqrt(Math.max(distSq, 1e-6));
      const nx = dist > 1e-4 ? dx / dist : 1;
      const nz = dist > 1e-4 ? dz / dist : 0;
      const overlap = (minDist - dist) * 0.5;

      if (!racers[i].isRemoteHuman) {
        a.pose.position = {
          x: a.pose.position.x - nx * overlap,
          y: a.pose.position.y,
          z: a.pose.position.z - nz * overlap,
        };
      }
      if (!racers[j].isRemoteHuman) {
        b.pose.position = {
          x: b.pose.position.x + nx * overlap,
          y: b.pose.position.y,
          z: b.pose.position.z + nz * overlap,
        };
      }

      const relVx = b.velocity.x - a.velocity.x;
      const relVz = b.velocity.z - a.velocity.z;
      const sepVel = relVx * nx + relVz * nz;

      if (sepVel < 0) {
        const aDashing = a.dashTimer > 0;
        const bDashing = b.dashTimer > 0;
        const aWeight = aDashing && !bDashing ? 0.35 : !aDashing && bDashing ? dashMult : 1.0;
        const bWeight = bDashing && !aDashing ? 0.35 : !bDashing && aDashing ? dashMult : 1.0;

        const baseImpulse = -(1 + KART_BUMP_RESTITUTION) * sepVel * 0.5;
        const normalVec: Vec3 = { x: nx, y: 0, z: nz };
        if (!racers[i].isRemoteHuman) {
          a.velocity = addVec3(a.velocity, scaleVec3(normalVec, -baseImpulse * aWeight));
        }
        if (!racers[j].isRemoteHuman) {
          b.velocity = addVec3(b.velocity, scaleVec3(normalVec, baseImpulse * bWeight));
        }
      }
    }
  }
}

export function updateRankings(state: RaceState): void {
  for (const r of state.racers) {
    if (!r.finished) {
      r.raceProgress = computeRaceProgress(
        r.kart,
        r.completedLaps,
        r.nextCheckpoint,
      );
    }
  }

  const ordered = [...state.racers].sort((a, b) => {
    const aRealFinish = a.finished && !a.dnf;
    const bRealFinish = b.finished && !b.dnf;
    if (aRealFinish && bRealFinish) {
      return (a.finishTime ?? 0) - (b.finishTime ?? 0);
    }
    if (aRealFinish) return -1;
    if (bRealFinish) return 1;
    return b.raceProgress - a.raceProgress;
  });

  for (let i = 0; i < ordered.length; i++) {
    ordered[i].rank = i + 1;
  }
}

export function finalizeOnlineDnfRacers(state: RaceState): void {
  for (const r of state.racers) {
    if (r.finished) continue;
    r.raceProgress = computeRaceProgress(
      r.kart,
      r.completedLaps,
      r.nextCheckpoint,
    );
    r.dnf = true;
    r.finished = true;
    r.finishTime = null;
  }
  updateRankings(state);
  state.phase = 'finished';
  state.finishCountdown = 0;
}

export function snapshotRoundStandings(state: Readonly<RaceState>): RoundStandingEntry[] {
  const items = state.racers.map((r, slot) => {
    const prog = r.finished
      ? TOTAL_LAPS
      : computeRaceProgress(r.kart, r.completedLaps, r.nextCheckpoint);
    return {
      slot,
      racer: r,
      progress: prog,
      hasRealFinish: r.finished && !r.dnf && r.finishTime !== null,
    };
  });

  items.sort((a, b) => {
    if (a.hasRealFinish && b.hasRealFinish) {
      return (a.racer.finishTime ?? 0) - (b.racer.finishTime ?? 0);
    }
    if (a.hasRealFinish) return -1;
    if (b.hasRealFinish) return 1;
    return b.progress - a.progress;
  });

  let fastestRacerId: CharacterId | null = null;
  if (state.fastestLapRacerId !== null) {
    const fastestEntry = state.racers.find(
      (r) => r.profile.characterId === state.fastestLapRacerId,
    );
    if (fastestEntry && fastestEntry.bestLapTime !== null) {
      fastestRacerId = fastestEntry.profile.characterId;
    }
  }
  if (fastestRacerId === null) {
    let bestTime = Infinity;
    for (let i = 0; i < state.racers.length; i++) {
      const bt = state.racers[i].bestLapTime;
      if (bt !== null && Number.isFinite(bt) && bt < bestTime) {
        bestTime = bt;
        fastestRacerId = state.racers[i].profile.characterId;
      }
    }
  }

  let runningFinishFloor = Math.max(0.01, state.raceElapsed);
  for (const it of items) {
    if (it.hasRealFinish && (it.racer.finishTime ?? 0) > runningFinishFloor) {
      runningFinishFloor = it.racer.finishTime ?? runningFinishFloor;
    }
  }

  return items.map((it, rankIdx) => {
    const rank = rankIdx + 1;
    let resolvedFinishTime: number;
    if (it.hasRealFinish) {
      resolvedFinishTime = it.racer.finishTime!;
    } else {
      const clampedProg = Math.max(0.08, Math.min(TOTAL_LAPS - 0.01, it.progress));
      const est = Math.max(
        runningFinishFloor + 0.15,
        state.raceElapsed * (TOTAL_LAPS / clampedProg),
      );
      resolvedFinishTime = Number.isFinite(est) ? est : runningFinishFloor + 1.0;
      runningFinishFloor = resolvedFinishTime;
    }

    return {
      slot: it.slot,
      racerId: it.racer.profile.characterId,
      characterId: it.racer.profile.characterId,
      name: state.isOnlineMatch ? it.racer.displayName : it.racer.profile.name,
      isPlayer: it.racer.profile.id === state.playerId,
      rank,
      finished: it.racer.finished,
      dnf: it.racer.dnf,
      finishTime: resolvedFinishTime,
      bestLapTime: it.racer.bestLapTime,
      gotFastestLap:
        fastestRacerId !== null &&
        it.racer.profile.characterId === fastestRacerId &&
        it.racer.bestLapTime !== null,
    };
  });
}

export function getPlayerEntry(state: RaceState): RacerEntry {
  return state.racers.find((r) => r.profile.id === state.playerId) ?? state.racers[0];
}

export function stepRace(
  state: RaceState,
  playerInput: KartInputFrame,
  dt: number,
  options?: { readonly isGuestClient?: boolean },
): void {
  const isGuestClient = options?.isGuestClient ?? false;

  if (state.phase === 'countdown') {
    if (!isGuestClient) {
      state.countdownTimer = Math.max(0, state.countdownTimer - dt);
      if (state.countdownTimer <= 1e-6) {
        state.countdownTimer = 0;
        state.phase = 'racing';
        state.goBannerTimer = GO_BANNER_DURATION;
      }
    }
    for (const r of state.racers) {
      r.kart.prevPose = {
        ...r.kart.pose,
        position: { ...r.kart.pose.position },
      };
    }
    return;
  }

  if (state.goBannerTimer > 0 && !isGuestClient) {
    state.goBannerTimer = Math.max(0, state.goBannerTimer - dt);
  }

  if (state.phase === 'racing') {
    state.raceElapsed += dt;
  }

  // Guest client only simulates its own local kart physics; Host owns bots, skills, and standings
  if (isGuestClient) {
    const localPlayer = getPlayerEntry(state);
    if (localPlayer.finished) {
      const cruiseInput = computeBotInput(
        localPlayer.aiState,
        localPlayer.kart,
        { ...localPlayer.profile, paceFactor: 0.68 },
        state.racers.map((r) => r.kart),
        state.track,
        dt,
        null,
        state.raceElapsed,
        false,
      );
      stepKart(
        localPlayer.kart,
        { ...cruiseInput, drift: false, skill: false },
        state.track,
        dt,
        DEFAULT_VEHICLE_TUNING,
        false,
        state.skillsEnabled,
      );
    } else {
      stepKart(
        localPlayer.kart,
        playerInput,
        state.track,
        dt,
        DEFAULT_VEHICLE_TUNING,
        state.phase === 'racing',
        state.skillsEnabled,
      );
    }
    return;
  }

  const allKarts = state.racers.map((r) => r.kart);

  for (const r of state.racers) {
    if (r.isRemoteHuman) {
      // Remote guest position comes from 20Hz KartPoseMsg; advance timers & checkpoints here
      if (r.kart.skillCooldown > 0) {
        r.kart.skillCooldown = Math.max(0, r.kart.skillCooldown - dt);
      }
      if (r.kart.dashTimer > 0) {
        r.kart.dashTimer = Math.max(0, r.kart.dashTimer - dt);
      }
      if (r.kart.shieldTimer > 0) {
        r.kart.shieldTimer = Math.max(0, r.kart.shieldTimer - dt);
      }
      if (r.kart.phaseTimer > 0) {
        r.kart.phaseTimer = Math.max(0, r.kart.phaseTimer - dt);
      }
      if (r.kart.spinoutTimer > 0) {
        r.kart.spinoutTimer = Math.max(0, r.kart.spinoutTimer - dt);
      }
      if (r.kart.knockbackTimer > 0) {
        r.kart.knockbackTimer = Math.max(0, r.kart.knockbackTimer - dt);
      }
      if (r.kart.energyPadLockout > 0) {
        r.kart.energyPadLockout = Math.max(0, r.kart.energyPadLockout - dt);
      }
      // Check energy pad cooldown reduction on Host for remote guest too
      if (
        state.skillsEnabled &&
        state.raceElapsed >= RACE_START_SKILL_LOCK_SECONDS &&
        r.kart.energyPadLockout <= 0 &&
        r.kart.skillCooldown > 0
      ) {
        for (const ep of state.track.energyPads) {
          const dx = r.kart.pose.position.x - ep.center.x;
          const dz = r.kart.pose.position.z - ep.center.z;
          if (dx * dx + dz * dz <= 4.5 * 4.5) {
            r.kart.skillCooldown = Math.max(
              0,
              r.kart.skillCooldown - ep.cooldownReductionSeconds,
            );
            r.kart.energyPadLockout = 1.2;
            state.skillWorld.events.push({
              type: 'energy_pad',
              racerId: r.profile.id,
              position: { ...r.kart.pose.position },
            });
            break;
          }
        }
      }

      checkCheckpointAdvance(r, r.lastCheckpointPos, r.kart.pose.position, state);
      r.lastCheckpointPos = { ...r.kart.pose.position };
      continue;
    }

    const prevPos = { ...r.kart.pose.position };

    let input: KartInputFrame;
    if (r.finished) {
      const cruiseInput = computeBotInput(
        r.aiState,
        r.kart,
        { ...r.profile, paceFactor: 0.68 },
        allKarts,
        state.track,
        dt,
        null,
        state.raceElapsed,
        false,
      );
      input = { ...cruiseInput, drift: false, skill: false };
    } else if (r.isBot) {
      input = computeBotInput(
        r.aiState,
        r.kart,
        r.profile,
        allKarts,
        state.track,
        dt,
        state.skillsEnabled ? state.skillWorld : null,
        state.raceElapsed,
        state.skillsEnabled,
      );
    } else {
      input = state.skillsEnabled ? playerInput : { ...playerInput, skill: false };
    }

    const skillJustPressed = input.skill && !r.kart.wasSkillPressed;
    r.kart.wasSkillPressed = input.skill;
    if (state.skillsEnabled && skillJustPressed) {
      tryActivateSkill(state.skillWorld, r, state.racers, state.track, {
        phase: state.phase,
        raceElapsed: state.raceElapsed,
        skillsEnabled: state.skillsEnabled,
      });
    }

    stepKart(
      r.kart,
      input,
      state.track,
      dt,
      DEFAULT_VEHICLE_TUNING,
      state.phase === 'racing' && !r.finished,
      state.skillsEnabled,
    );
    checkCheckpointAdvance(r, prevPos, r.kart.pose.position, state);
    r.lastCheckpointPos = { ...r.kart.pose.position };
  }

  if (state.skillsEnabled) {
    stepSkills(state.skillWorld, state.racers, state.track, dt);
  }
  resolveKartCollisions(state.racers);
  updateRankings(state);

  if (state.isOnlineMatch) {
    if (state.phase === 'racing') {
      if (state.finishedCount >= 1 && state.finishCountdown === null) {
        state.finishCountdown = ONLINE_FINISH_COUNTDOWN_SECONDS;
      } else if (state.finishCountdown !== null) {
        state.finishCountdown = Math.max(0, state.finishCountdown - dt);
      }

      const allHumansFinished = state.racers.every((r) => r.isBot || r.finished);
      if (
        allHumansFinished ||
        (state.finishCountdown !== null && state.finishCountdown <= 0)
      ) {
        finalizeOnlineDnfRacers(state);
      }
    }
  } else if (state.phase === 'racing') {
    const player = getPlayerEntry(state);
    if (player.finished) {
      if (state.finishCountdown === null) {
        state.finishCountdown = SOLO_FINISH_COUNTDOWN_SECONDS;
      } else {
        state.finishCountdown = Math.max(0, state.finishCountdown - dt);
      }
    }

    const allRacersFinished = state.racers.every((r) => r.finished);
    if (allRacersFinished) {
      state.phase = 'finished';
      state.finishCountdown = 0;
    } else if (
      player.finished &&
      state.finishCountdown !== null &&
      state.finishCountdown <= 0
    ) {
      finalizeOnlineDnfRacers(state);
    }
  }
}

import {
  COUNTDOWN_DURATION,
  GO_BANNER_DURATION,
  RACER_ROSTER,
  TOTAL_LAPS,
  type RacerProfile,
} from '../config/raceConfig.ts';
import { SKILLS_BY_ID } from '../config/skills.ts';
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
}

export interface RaceState {
  track: TrackData;
  readonly racers: readonly RacerEntry[];
  readonly skillWorld: SkillWorldState;
  playerSlot: number;
  playerId: string;
  phase: RacePhase;
  countdownTimer: number;
  goBannerTimer: number;
  raceElapsed: number;
  finishedCount: number;
}

export interface OnlineSlotSpec {
  readonly slot: number;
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
): RaceState {
  const clampedSlot = Math.max(0, Math.min(RACER_ROSTER.length - 1, playerSlot));
  const racers: RacerEntry[] = RACER_ROSTER.map((profile, idx) => {
    const isBot = idx !== clampedSlot;
    const kart = createKartState(profile.id, track, idx);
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
      rank: idx + 1,
      finished: false,
      finishTime: null,
    };
  });

  const state: RaceState = {
    track,
    racers,
    skillWorld: createSkillWorldState(),
    playerSlot: clampedSlot,
    playerId: RACER_ROSTER[clampedSlot].id,
    phase: 'countdown',
    countdownTimer: COUNTDOWN_DURATION,
    goBannerTimer: 0,
    raceElapsed: 0,
    finishedCount: 0,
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
): void {
  if (nextTrack) {
    state.track = nextTrack;
  }
  const slot =
    nextPlayerSlot !== undefined ? nextPlayerSlot : state.playerSlot;
  const fresh = createRaceState(state.track, slot);
  state.playerSlot = fresh.playerSlot;
  state.playerId = fresh.playerId;
  state.phase = fresh.phase;
  state.countdownTimer = fresh.countdownTimer;
  state.goBannerTimer = fresh.goBannerTimer;
  state.raceElapsed = 0;
  state.finishedCount = 0;
  clearSkillWorld(state.skillWorld);

  for (let i = 0; i < state.racers.length; i++) {
    const target = state.racers[i];
    const src = fresh.racers[i];
    target.isBot = src.isBot;
    target.isRemoteHuman = false;
    target.remoteUserId = null;
    target.displayName = src.displayName;

    target.kart.pose = src.kart.pose;
    target.kart.prevPose = src.kart.prevPose;
    target.kart.velocity = src.kart.velocity;
    target.kart.speed = 0;
    target.kart.steerVisual = 0;
    target.kart.wheelSpin = 0;
    target.kart.isDrifting = false;
    target.kart.driftDir = 0;
    target.kart.driftCharge = 0;
    target.kart.driftTier = 0;
    target.kart.boostTimer = 0;
    target.kart.boostBonusSpeed = 0;
    target.kart.boostColorTier = 'none';
    target.kart.hopVelY = 0;
    target.kart.wasDriftPressed = false;
    target.kart.wasSkillPressed = false;
    target.kart.isOffRoad = src.kart.isOffRoad;
    target.kart.onBoostPad = false;
    target.kart.onEnergyPad = false;
    target.kart.energyPadLockout = 0;
    target.kart.energyPadHitThisTick = false;
    target.kart.wallHitTimer = 0;
    target.kart.skillCooldown = 0;
    target.kart.dashTimer = 0;
    target.kart.dashBonusSpeed = 0;
    target.kart.shieldTimer = 0;
    target.kart.spinoutTimer = 0;
    target.kart.spinoutVisualAngle = 0;
    target.kart.knockbackTimer = 0;
    target.kart.lastValidT = src.kart.lastValidT;
    target.kart.lastValidLateral = src.kart.lastValidLateral;
    target.kart.wrongWayDist = 0;
    target.kart.isWrongWay = false;
    target.kart.wrongWayRespawnCount = 0;
    target.kart.wrongWayRecoveryLockTimer = 0;
    target.kart.trackQuery = src.kart.trackQuery;

    target.aiState.lastProgressS = src.aiState.lastProgressS;
    target.aiState.stallTimer = 0;
    target.aiState.recoveryTimer = 0;

    target.lastCheckpointPos = { ...src.kart.pose.position };
    target.completedLaps = 0;
    target.currentLap = 1;
    target.nextCheckpoint = 1;
    target.raceProgress = src.raceProgress;
    target.rank = src.rank;
    target.finished = false;
    target.finishTime = null;
  }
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
      entry.completedLaps += 1;
      if (entry.completedLaps >= TOTAL_LAPS) {
        entry.finished = true;
        entry.finishTime = state.raceElapsed;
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
    if (a.finished && b.finished) {
      return (a.finishTime ?? 0) - (b.finishTime ?? 0);
    }
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.raceProgress - a.raceProgress;
  });

  for (let i = 0; i < ordered.length; i++) {
    ordered[i].rank = i + 1;
  }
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

  if (!isGuestClient) {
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
      );
      stepKart(
        localPlayer.kart,
        { ...cruiseInput, drift: false, skill: false },
        state.track,
        dt,
        DEFAULT_VEHICLE_TUNING,
        false,
      );
    } else {
      stepKart(
        localPlayer.kart,
        playerInput,
        state.track,
        dt,
        DEFAULT_VEHICLE_TUNING,
        state.phase === 'racing',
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
      if (r.kart.energyPadLockout <= 0 && r.kart.skillCooldown > 0) {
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
        state.skillWorld,
      );
    } else {
      input = playerInput;
    }

    const skillJustPressed = input.skill && !r.kart.wasSkillPressed;
    r.kart.wasSkillPressed = input.skill;
    if (skillJustPressed) {
      tryActivateSkill(state.skillWorld, r, state.racers, state.track);
    }

    stepKart(
      r.kart,
      input,
      state.track,
      dt,
      DEFAULT_VEHICLE_TUNING,
      state.phase === 'racing' && !r.finished,
    );
    checkCheckpointAdvance(r, prevPos, r.kart.pose.position, state);
    r.lastCheckpointPos = { ...r.kart.pose.position };
  }

  stepSkills(state.skillWorld, state.racers, state.track, dt);
  resolveKartCollisions(state.racers);
  updateRankings(state);

  const player = getPlayerEntry(state);
  if (player.finished && state.phase === 'racing') {
    state.phase = 'finished';
  }
}

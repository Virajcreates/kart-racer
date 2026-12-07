import type { TrackId } from '../config/tracks.ts';
import type { DriftTier } from '../sim/KartSim.ts';
import type { RacePhase } from '../sim/RaceSim.ts';

export type NetRole = 'offline' | 'host' | 'guest';
export type MatchPhase = 'lobby' | RacePhase;

export interface PlayerLobbyState {
  userId: string;
  name: string;
  slot: number;
  ready: boolean;
}

export interface MatchSlotAssignment {
  slot: number;
  racerId: string;
  userId: string | null;
  displayName: string;
  isBot: boolean;
}

export interface MatchStanding {
  slot: number;
  racerId: string;
  rank: number;
  completedLaps: number;
  currentLap: number;
  finished: boolean;
  finishTime: number | null;
}

export interface MatchState {
  phase: MatchPhase;
  trackId: TrackId;
  countdownTimer: number;
  goBannerTimer: number;
  raceElapsed: number;
  raceSeq: number;
  slots: MatchSlotAssignment[];
  standings: MatchStanding[];
}

export interface KartPoseMsg {
  slot: number;
  seq: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  visualSlipYaw: number;
  pitch: number;
  roll: number;
  hopOffset: number;
  speed: number;
  steer: number;
  driftTier: DriftTier;
  isDrifting: boolean;
  boostTimer: number;
  dashTimer: number;
  shieldTimer: number;
  spinoutTimer: number;
  knockbackTimer: number;
  spinoutVisualAngle: number;
  t: number;
  lap: number;
  nextCp: number;
}

export interface SkillReqMsg {
  slot: number;
  seq: number;
}

export interface WireOrb {
  id: number;
  ownerId: string;
  targetId: string | null;
  s: number;
  lat: number;
  x: number;
  y: number;
  z: number;
  life: number;
}

export interface WireMine {
  id: number;
  ownerId: string;
  s: number;
  lat: number;
  x: number;
  y: number;
  z: number;
  life: number;
}

export interface WirePulse {
  id: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  maxRadius: number;
  life: number;
  maxLife: number;
  colorHex: number;
}

export interface WorldSnapMsg {
  seq: number;
  phase: MatchPhase;
  countdownTimer: number;
  goBannerTimer: number;
  raceElapsed: number;
  bots: KartPoseMsg[];
  orbs: WireOrb[];
  mines: WireMine[];
  pulses: WirePulse[];
  standings: MatchStanding[];
  cooldowns: number[];
}

export type HitEventKind =
  | 'orb_hit'
  | 'mine_hit'
  | 'knockback'
  | 'shield_block'
  | 'dash_approved'
  | 'energy_pad';

export interface HitEventMsg {
  seq: number;
  kind: HitEventKind;
  targetSlot: number;
  sourceId: string;
  spinoutDuration: number;
  impulseX: number;
  impulseZ: number;
  hopVel: number;
  speedFactor: number;
  hitCount: number;
  cooldownSeconds: number;
}

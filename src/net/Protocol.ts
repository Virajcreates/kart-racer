import type { CharacterId, LineupTuple } from '../config/raceConfig.ts';
import type { TrackId } from '../config/tracks.ts';
import type { DriftTier } from '../sim/KartSim.ts';
import type { RacePhase } from '../sim/RaceSim.ts';
import type { TournamentRuleset, TournamentSnapshot } from '../sim/TournamentSim.ts';

export type NetRole = 'offline' | 'host' | 'guest';
export type MatchPhase = 'lobby' | RacePhase;
export type MatchMode = 'single' | 'tournament';

export interface PlayerLobbyState {
  userId: string;
  name: string;
  slot: number;
  characterId?: CharacterId;
  ready: boolean;
}

export interface LobbyClaimMsg {
  characterId: CharacterId;
  name?: string;
  seq?: number;
}

export interface MatchSeat {
  slot: number;
  characterId: CharacterId;
  userId: string | null;
  name: string;
  isHost: boolean;
  connected: boolean;
}

export interface MatchSlotAssignment {
  slot: number;
  characterId?: CharacterId;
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
  dnf?: boolean;
}

export interface MatchState {
  phase: MatchPhase;
  matchMode?: MatchMode;
  tournamentRuleset?: TournamentRuleset;
  hostUserId?: string;
  trackId: TrackId;
  lineup?: LineupTuple;
  gridOrderSlots?: number[];
  lobbyVersion?: number;
  countdownTimer: number;
  goBannerTimer: number;
  raceElapsed: number;
  finishCountdown: number | null;
  raceSeq: number;
  roundLoading?: boolean;
  loadingRoundIndex?: number;
  tournament?: TournamentSnapshot | null;
  seats?: MatchSeat[];
  slots: MatchSlotAssignment[];
  standings: MatchStanding[];
}

export interface RoundReadyMsg {
  roundIndex: number;
  raceSeq: number;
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

export interface WireBlink {
  id: number;
  x0: number;
  y0: number;
  z0: number;
  x1: number;
  y1: number;
  z1: number;
  colorHex: number;
}

export interface WorldSnapMsg {
  seq: number;
  phase: MatchPhase;
  countdownTimer: number;
  goBannerTimer: number;
  raceElapsed: number;
  finishCountdown: number | null;
  bots: KartPoseMsg[];
  orbs: WireOrb[];
  mines: WireMine[];
  pulses: WirePulse[];
  blinks?: WireBlink[];
  standings: MatchStanding[];
  cooldowns: number[];
}

export type HitEventKind =
  | 'orb_hit'
  | 'mine_hit'
  | 'knockback'
  | 'shield_block'
  | 'dash_approved'
  | 'blink_approved'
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
  warpX?: number;
  warpY?: number;
  warpZ?: number;
  warpYaw?: number;
  originX?: number;
  originY?: number;
  originZ?: number;
}

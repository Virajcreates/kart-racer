import {
  createUserIdentity,
  exportUserIdentity,
  importUserIdentity,
  joinRoom,
  roles,
  type MessageAction,
  type RolesPluginApi,
  type RoomError,
  type RoomWithPlugins,
  type SelfInfo,
  type SharedState,
  type TurnServerConfig,
  type Unsubscribe,
  type UserIdentity,
  type UserState,
} from 'trystero';
import {
  DEFAULT_LINEUP,
  MAX_RACERS,
  normalizeLineup,
  RACER_BY_CHARACTER_ID,
  type CharacterId,
} from '../config/raceConfig.ts';
import type {
  HitEventMsg,
  KartPoseMsg,
  LobbyClaimMsg,
  MatchSeat,
  MatchState,
  NetRole,
  PlayerLobbyState,
  RoundReadyMsg,
  SkillReqMsg,
  WorldSnapMsg,
} from './Protocol.ts';

export const TRYSTERO_APP_ID = 'kart-racer-arcade-v1';
const TAB_IDENTITY_STORAGE_KEY = 'kart-racer-tab-identity-v1';
const TURN_FETCH_TIMEOUT_MS = 2500;
const PUBLIC_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

export type RoomEventCallbacks = {
  onPlayersChanged?: (players: Readonly<Record<string, PlayerLobbyState>>) => void;
  onMatchStateChanged?: (match: MatchState) => void;
  onLobbyClaim?: (msg: LobbyClaimMsg, userId: string, peerId: string) => void;
  onRoundReady?: (msg: RoundReadyMsg, userId: string, peerId: string) => void;
  onKartPose?: (msg: KartPoseMsg, userId: string, peerId: string) => void;
  onSkillReq?: (msg: SkillReqMsg, userId: string, peerId: string) => void;
  onWorldSnap?: (msg: WorldSnapMsg, userId: string, peerId: string) => void;
  onHitEvent?: (msg: HitEventMsg, userId: string, peerId: string) => void;
  onUserLeave?: (userId: string, peerId: string) => void;
  onUserJoin?: (userId: string, peerId: string) => void;
  onError?: (error: RoomError) => void;
};

export interface NetRateStats {
  readonly role: NetRole;
  readonly peerCount: number;
  readonly txPerSec: number;
  readonly rxPerSec: number;
}

export function generateShortRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = 'KART-';
  for (let i = 0; i < 4; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

async function getOrCreateTabIdentity(): Promise<UserIdentity> {
  try {
    const cached = sessionStorage.getItem(TAB_IDENTITY_STORAGE_KEY);
    if (cached) {
      return await importUserIdentity(cached);
    }
  } catch {
    // Ignore storage or corrupt identity and mint a fresh ephemeral one
  }
  const identity = await createUserIdentity();
  try {
    sessionStorage.setItem(TAB_IDENTITY_STORAGE_KEY, exportUserIdentity(identity));
  } catch {
    // Non-fatal if sessionStorage is unavailable
  }
  return identity;
}

function hasTurnScheme(urls: string | string[]): boolean {
  const list = Array.isArray(urls) ? urls : [urls];
  return list.some((u) => /^turns?:/i.test(u));
}

async function fetchIceServersForRoom(): Promise<{
  rtcConfig: RTCConfiguration;
  turnConfig: TurnServerConfig[];
}> {
  const turnConfig: TurnServerConfig[] = [];
  const extraStun: RTCIceServer[] = [];

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), TURN_FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch('/api/turn', {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    const contentType = resp.headers.get('content-type') ?? '';
    if (resp.ok && contentType.includes('application/json')) {
      const payload = (await resp.json()) as { iceServers?: unknown };
      const list = Array.isArray(payload?.iceServers) ? payload.iceServers : [];
      for (const raw of list) {
        if (!raw || typeof raw !== 'object') continue;
        const entry = raw as Record<string, unknown>;
        const urls = entry.urls;
        if (typeof urls !== 'string' && !Array.isArray(urls)) continue;
        const cleanUrls = Array.isArray(urls)
          ? urls.filter((u): u is string => typeof u === 'string')
          : urls;
        if (hasTurnScheme(cleanUrls)) {
          const turnEntry: TurnServerConfig = { urls: cleanUrls };
          if (typeof entry.username === 'string') turnEntry.username = entry.username;
          if (typeof entry.credential === 'string') turnEntry.credential = entry.credential;
          turnConfig.push(turnEntry);
        } else {
          extraStun.push({ urls: cleanUrls });
        }
      }
    }
  } catch {
    // Offline/local dev or timed out — cleanly fall back to public STUN servers
  } finally {
    window.clearTimeout(timer);
  }

  return {
    rtcConfig: {
      iceServers: [...PUBLIC_STUN_SERVERS, ...extraStun],
    },
    turnConfig,
  };
}

function createInitialMatchState(
  hostUserId: string,
  hostName: string,
  hostSlot: number,
  hostCharacter: CharacterId = 'apex',
): MatchState {
  const lineup = normalizeLineup([hostCharacter], DEFAULT_LINEUP, MAX_RACERS);
  const seats: MatchSeat[] = lineup.map((characterId, idx) => {
    const racer = RACER_BY_CHARACTER_ID[characterId];
    const isHost = idx === hostSlot;
    return {
      slot: idx,
      characterId,
      userId: isHost ? hostUserId : null,
      name: isHost ? hostName : `${racer.name} (Bot)`,
      isHost,
      connected: isHost,
    };
  });
  return {
    phase: 'lobby',
    matchMode: 'single',
    tournamentRuleset: 'skills',
    hostUserId,
    trackId: 'sunset_circuit',
    lineup,
    gridOrderSlots: [0, 1, 2, 3],
    lobbyVersion: 1,
    countdownTimer: 3.0,
    goBannerTimer: 0,
    raceElapsed: 0,
    finishCountdown: null,
    raceSeq: 0,
    roundLoading: false,
    loadingRoundIndex: 0,
    tournament: null,
    seats,
    slots: lineup.map((characterId, idx) => {
      const racer = RACER_BY_CHARACTER_ID[characterId];
      const isHost = idx === hostSlot;
      return {
        slot: idx,
        characterId,
        racerId: racer.id,
        userId: isHost ? hostUserId : null,
        displayName: isHost ? hostName : `${racer.name} (Bot)`,
        isBot: !isHost,
      };
    }),
    standings: lineup.map((characterId, idx) => ({
      slot: idx,
      racerId: RACER_BY_CHARACTER_ID[characterId].id,
      rank: idx + 1,
      completedLaps: 0,
      currentLap: 1,
      finished: false,
      finishTime: null,
      dnf: false,
    })),
  };
}

type KartRolesRoom = RoomWithPlugins<readonly [ReturnType<typeof roles>]>;

export class RoomManager {
  private room: KartRolesRoom | null = null;
  private selfInfo: SelfInfo | null = null;
  private role: NetRole = 'offline';
  private callbacks: RoomEventCallbacks = {};
  private turnConfigured = false;

  private playerState: UserState<PlayerLobbyState> | null = null;
  private matchState: SharedState<MatchState | null> | null = null;
  private lobbyClaimAction: MessageAction<LobbyClaimMsg> | null = null;
  private roundReadyAction: MessageAction<RoundReadyMsg> | null = null;
  private kartPoseAction: MessageAction<KartPoseMsg> | null = null;
  private skillReqAction: MessageAction<SkillReqMsg> | null = null;
  private worldSnapAction: MessageAction<WorldSnapMsg> | null = null;
  private hitEventAction: MessageAction<HitEventMsg> | null = null;

  private readonly unsubs: Unsubscribe[] = [];
  private readonly userToPeer = new Map<string, string>();
  private txCountWindow = 0;
  private rxCountWindow = 0;
  private lastRateRollMs = performance.now();
  private txPerSec = 0;
  private rxPerSec = 0;

  public setCallbacks(callbacks: RoomEventCallbacks): void {
    this.callbacks = callbacks;
  }

  public getRole(): NetRole {
    return this.role;
  }

  public hasTurnConfigured(): boolean {
    return this.turnConfigured;
  }

  public getSelfInfo(): SelfInfo | null {
    return this.selfInfo;
  }

  public getInviteUrl(): string {
    if (!this.selfInfo) return '';
    const url = new URL(window.location.href);
    url.searchParams.set('room', this.selfInfo.roomId);
    return url.toString();
  }

  public getPlayers(): Readonly<Record<string, PlayerLobbyState>> {
    return this.playerState ? this.playerState.getAll() : {};
  }

  public getMatchState(): MatchState | null {
    return this.matchState ? this.matchState.get() : null;
  }

  public getConnectedUserIds(): string[] {
    if (!this.room) return [];
    const users = this.room.getUsers();
    return Object.keys(users);
  }

  public getRateStats(nowMs: number): NetRateStats {
    const elapsedMs = nowMs - this.lastRateRollMs;
    if (elapsedMs >= 1000) {
      const sec = elapsedMs / 1000;
      this.txPerSec = Math.round(this.txCountWindow / sec);
      this.rxPerSec = Math.round(this.rxCountWindow / sec);
      this.txCountWindow = 0;
      this.rxCountWindow = 0;
      this.lastRateRollMs = nowMs;
    }
    const peerCount = this.room ? Object.keys(this.room.getPeers()).length : 0;
    return {
      role: this.role,
      peerCount,
      txPerSec: this.txPerSec,
      rxPerSec: this.rxPerSec,
    };
  }

  public async createHostRoom(
    shortCode: string,
    displayName: string,
    initialSlot: number,
    initialCharacter: CharacterId = DEFAULT_LINEUP[0],
  ): Promise<SelfInfo> {
    await this.leave();
    const [identity, ice] = await Promise.all([
      getOrCreateTabIdentity(),
      fetchIceServersForRoom(),
    ]);
    this.turnConfigured = ice.turnConfig.length > 0;

    const room = joinRoom(
      {
        appId: TRYSTERO_APP_ID,
        maxUsers: 4,
        identity,
        rtcConfig: ice.rtcConfig,
        ...(ice.turnConfig.length > 0 ? { turnConfig: ice.turnConfig } : {}),
        use: [roles({ selfAsAdmin: true })],
      },
      shortCode,
    );

    this.room = room;
    this.role = 'host';
    const self = await room.getSelf();
    this.selfInfo = self;

    const initialPlayer: PlayerLobbyState = {
      userId: self.userId,
      name: displayName,
      slot: initialSlot,
      characterId: initialCharacter,
      ready: true,
    };
    const initialMatch = createInitialMatchState(
      self.userId,
      displayName,
      initialSlot,
      initialCharacter,
    );

    this.bindRoomChannels(room, initialPlayer);
    await this.playerState?.set(initialPlayer);
    await this.matchState?.set(initialMatch);
    return self;
  }

  public async joinGuestRoom(
    roomIdFromUrl: string,
    displayName: string,
    preferredSlot: number,
    preferredCharacter: CharacterId = 'nova',
  ): Promise<SelfInfo> {
    await this.leave();
    const [identity, ice] = await Promise.all([
      getOrCreateTabIdentity(),
      fetchIceServersForRoom(),
    ]);
    this.turnConfigured = ice.turnConfig.length > 0;

    const room = joinRoom(
      {
        appId: TRYSTERO_APP_ID,
        maxUsers: 4,
        identity,
        rtcConfig: ice.rtcConfig,
        ...(ice.turnConfig.length > 0 ? { turnConfig: ice.turnConfig } : {}),
        use: [roles()],
      },
      roomIdFromUrl.trim(),
    );

    this.room = room;
    this.role = 'guest';
    const self = await room.getSelf();
    this.selfInfo = self;

    const initialPlayer: PlayerLobbyState = {
      userId: self.userId,
      name: displayName,
      slot: preferredSlot,
      characterId: preferredCharacter,
      ready: true,
    };

    this.bindRoomChannels(room, initialPlayer);
    await this.playerState?.set(initialPlayer);
    return self;
  }

  private bindRoomChannels(
    room: KartRolesRoom,
    initialPlayer: PlayerLobbyState,
  ): void {
    this.playerState = room.makeUserState<PlayerLobbyState>('player', initialPlayer);
    this.matchState = room.makeState<MatchState>('match', null, {
      roles: ['admin'],
    });
    this.lobbyClaimAction = room.makeAction<LobbyClaimMsg>('lobbyClaim');
    this.roundReadyAction = room.makeAction<RoundReadyMsg>('roundReady');
    this.kartPoseAction = room.makeAction<KartPoseMsg>('kartPose');
    this.skillReqAction = room.makeAction<SkillReqMsg>('skillReq');
    this.worldSnapAction = room.makeAction<WorldSnapMsg>('worldSnap');
    this.hitEventAction = room.makeAction<HitEventMsg>('hitEvent');

    this.unsubs.push(
      this.playerState.onChange(
        () => {
          this.callbacks.onPlayersChanged?.(this.getPlayers());
        },
        { replay: true },
      ),
    );

    this.unsubs.push(
      this.matchState.onChange(
        (next) => {
          if (next) {
            this.callbacks.onMatchStateChanged?.(next);
          }
        },
        { replay: true },
      ),
    );

    this.unsubs.push(
      this.lobbyClaimAction.onMessage((msg, ctx) => {
        this.rxCountWindow += 1;
        this.userToPeer.set(ctx.userId, ctx.peerId);
        this.callbacks.onLobbyClaim?.(msg, ctx.userId, ctx.peerId);
      }),
    );

    this.unsubs.push(
      this.roundReadyAction.onMessage((msg, ctx) => {
        this.rxCountWindow += 1;
        this.userToPeer.set(ctx.userId, ctx.peerId);
        this.callbacks.onRoundReady?.(msg, ctx.userId, ctx.peerId);
      }),
    );

    this.unsubs.push(
      this.kartPoseAction.onMessage((msg, ctx) => {
        this.rxCountWindow += 1;
        this.userToPeer.set(ctx.userId, ctx.peerId);
        this.callbacks.onKartPose?.(msg, ctx.userId, ctx.peerId);
      }),
    );

    this.unsubs.push(
      this.skillReqAction.onMessage((msg, ctx) => {
        this.rxCountWindow += 1;
        this.userToPeer.set(ctx.userId, ctx.peerId);
        this.callbacks.onSkillReq?.(msg, ctx.userId, ctx.peerId);
      }),
    );

    this.unsubs.push(
      this.worldSnapAction.onMessage((msg, ctx) => {
        this.rxCountWindow += 1;
        this.userToPeer.set(ctx.userId, ctx.peerId);
        this.callbacks.onWorldSnap?.(msg, ctx.userId, ctx.peerId);
      }),
    );

    this.unsubs.push(
      this.hitEventAction.onMessage((msg, ctx) => {
        this.rxCountWindow += 1;
        this.userToPeer.set(ctx.userId, ctx.peerId);
        this.callbacks.onHitEvent?.(msg, ctx.userId, ctx.peerId);
      }),
    );

    this.unsubs.push(
      room.onUserJoin((ctx) => {
        this.userToPeer.set(ctx.userId, ctx.peerId);
        this.callbacks.onUserJoin?.(ctx.userId, ctx.peerId);
      }),
    );

    this.unsubs.push(
      room.onUserLeave((ctx) => {
        this.userToPeer.delete(ctx.userId);
        this.callbacks.onUserLeave?.(ctx.userId, ctx.peerId);
      }),
    );

    this.unsubs.push(
      room.onError((err) => {
        this.callbacks.onError?.(err);
      }),
    );

    // Ensure roles plugin API is typed cleanly for future admin extensions
    const _rolesCheck: RolesPluginApi = room;
    void _rolesCheck;
  }

  public async setLocalPlayerProfile(next: PlayerLobbyState): Promise<void> {
    if (!this.playerState) return;
    await this.playerState.set(next);
  }

  public async setMatchState(next: MatchState): Promise<void> {
    if (!this.matchState || this.role !== 'host') return;
    await this.matchState.set(next);
  }

  public sendLobbyClaim(msg: LobbyClaimMsg): void {
    if (!this.lobbyClaimAction) return;
    this.txCountWindow += 1;
    void this.lobbyClaimAction.send(msg).catch(() => {});
  }

  public sendRoundReady(msg: RoundReadyMsg): void {
    if (!this.roundReadyAction) return;
    this.txCountWindow += 1;
    void this.roundReadyAction.send(msg).catch(() => {});
  }

  public sendKartPose(msg: KartPoseMsg): void {
    if (!this.kartPoseAction) return;
    this.txCountWindow += 1;
    void this.kartPoseAction.send(msg).catch(() => {});
  }

  public sendSkillReq(msg: SkillReqMsg): void {
    if (!this.skillReqAction) return;
    this.txCountWindow += 1;
    void this.skillReqAction.send(msg).catch(() => {});
  }

  public sendWorldSnap(msg: WorldSnapMsg): void {
    if (!this.worldSnapAction || this.role !== 'host') return;
    this.txCountWindow += 1;
    void this.worldSnapAction.send(msg).catch(() => {});
  }

  public sendHitEvent(msg: HitEventMsg, targetUserId?: string): void {
    if (!this.hitEventAction || this.role !== 'host') return;
    this.txCountWindow += 1;
    const peerId = targetUserId ? this.userToPeer.get(targetUserId) : undefined;
    if (targetUserId && peerId) {
      void this.hitEventAction.send(msg, { target: peerId }).catch(() => {});
    } else {
      void this.hitEventAction.send(msg).catch(() => {});
    }
  }

  public async leave(): Promise<void> {
    for (const unsub of this.unsubs) {
      unsub();
    }
    this.unsubs.length = 0;
    this.userToPeer.clear();

    if (this.room) {
      try {
        await this.room.leave();
      } catch {
        // Ignore teardown errors
      }
    }

    this.room = null;
    this.selfInfo = null;
    this.role = 'offline';
    this.turnConfigured = false;
    this.playerState = null;
    this.matchState = null;
    this.lobbyClaimAction = null;
    this.roundReadyAction = null;
    this.kartPoseAction = null;
    this.skillReqAction = null;
    this.worldSnapAction = null;
    this.hitEventAction = null;
    this.txCountWindow = 0;
    this.rxCountWindow = 0;
    this.txPerSec = 0;
    this.rxPerSec = 0;
  }
}

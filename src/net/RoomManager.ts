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
  type Unsubscribe,
  type UserIdentity,
  type UserState,
} from 'trystero';
import { RACER_ROSTER } from '../config/raceConfig.ts';
import type {
  HitEventMsg,
  KartPoseMsg,
  MatchState,
  NetRole,
  PlayerLobbyState,
  SkillReqMsg,
  WorldSnapMsg,
} from './Protocol.ts';

export const TRYSTERO_APP_ID = 'kart-racer-arcade-v1';
const TAB_IDENTITY_STORAGE_KEY = 'kart-racer-tab-identity-v1';

export type RoomEventCallbacks = {
  onPlayersChanged?: (players: Readonly<Record<string, PlayerLobbyState>>) => void;
  onMatchStateChanged?: (match: MatchState) => void;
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

function createInitialMatchState(hostUserId: string, hostName: string, hostSlot: number): MatchState {
  return {
    phase: 'lobby',
    trackId: 'sunset_circuit',
    countdownTimer: 3.0,
    goBannerTimer: 0,
    raceElapsed: 0,
    raceSeq: 0,
    slots: RACER_ROSTER.map((racer, idx) => {
      const isHost = idx === hostSlot;
      return {
        slot: idx,
        racerId: racer.id,
        userId: isHost ? hostUserId : null,
        displayName: isHost ? hostName : `${racer.name} (Bot)`,
        isBot: !isHost,
      };
    }),
    standings: RACER_ROSTER.map((racer, idx) => ({
      slot: idx,
      racerId: racer.id,
      rank: idx + 1,
      completedLaps: 0,
      currentLap: 1,
      finished: false,
      finishTime: null,
    })),
  };
}

type KartRolesRoom = RoomWithPlugins<readonly [ReturnType<typeof roles>]>;

export class RoomManager {
  private room: KartRolesRoom | null = null;
  private selfInfo: SelfInfo | null = null;
  private role: NetRole = 'offline';
  private callbacks: RoomEventCallbacks = {};

  private playerState: UserState<PlayerLobbyState> | null = null;
  private matchState: SharedState<MatchState | null> | null = null;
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
  ): Promise<SelfInfo> {
    await this.leave();
    const identity = await getOrCreateTabIdentity();

    const room = joinRoom(
      {
        appId: TRYSTERO_APP_ID,
        maxUsers: 4,
        identity,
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
      ready: true,
    };
    const initialMatch = createInitialMatchState(self.userId, displayName, initialSlot);

    this.bindRoomChannels(room, initialPlayer);
    await this.playerState?.set(initialPlayer);
    await this.matchState?.set(initialMatch);
    return self;
  }

  public async joinGuestRoom(
    roomIdFromUrl: string,
    displayName: string,
    preferredSlot: number,
  ): Promise<SelfInfo> {
    await this.leave();
    const identity = await getOrCreateTabIdentity();

    const room = joinRoom(
      {
        appId: TRYSTERO_APP_ID,
        maxUsers: 4,
        identity,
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
    this.playerState = null;
    this.matchState = null;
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

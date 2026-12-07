import './style.css';
import { Vector3 } from 'three';
import { AudioEngine } from './audio/AudioEngine.ts';
import { RACER_ROSTER } from './config/raceConfig.ts';
import type { TrackId } from './config/tracks.ts';
import {
  DEFAULT_VEHICLE_TUNING,
  MAX_SIM_SUBSTEPS,
  SIM_FIXED_DT,
} from './config/vehicleTuning.ts';
import { InputSampler } from './input/InputSampler.ts';
import {
  applyHitEventToKart,
  NetSync,
  reassignDisconnectedSlotToBot,
  serializeKartPose,
} from './net/NetSync.ts';
import type {
  MatchSlotAssignment,
  MatchState,
  PlayerLobbyState,
  WorldSnapMsg,
} from './net/Protocol.ts';
import { generateShortRoomCode, RoomManager } from './net/RoomManager.ts';
import { ChaseCamera } from './render/ChaseCamera.ts';
import { getKartAssetKey, KartLoader } from './render/KartLoader.ts';
import { createPlaceholderKart, type KartView } from './render/KartMesh.ts';
import { ParticlePool } from './render/ParticlePool.ts';
import { PropLoader } from './render/PropLoader.ts';
import { SceneManager } from './render/SceneManager.ts';
import { SkillViews } from './render/SkillViews.ts';
import { buildTrackScene, type BuiltTrack } from './render/TrackBuilder.ts';
import {
  forwardFromYaw,
  interpolateKartPose,
  rightFromYaw,
  type BoostColorTier,
  type DriftTier,
  type KartPose,
} from './sim/KartSim.ts';
import {
  applyRemoteKartSnapshot,
  configureOnlineSlots,
  consumeSkillEvents,
  createRaceState,
  getPlayerEntry,
  handOffSlotToBot,
  resetRace,
  stepRace,
  updateRankings,
} from './sim/RaceSim.ts';
import { tryActivateSkill, type SkillEvent } from './sim/SkillSystem.ts';
import { createTrack } from './sim/TrackMath.ts';
import { CharacterSelect } from './ui/CharacterSelect.ts';
import { DebugHud } from './ui/DebugHud.ts';
import { LobbyUI } from './ui/LobbyUI.ts';
import { RaceHud } from './ui/RaceHud.ts';

const REDUCED_MOTION_KEY = 'kart-racer-reduced-motion-v1';

const appRoot = document.querySelector<HTMLDivElement>('#app');
if (!appRoot) {
  throw new Error('Missing #app mount element');
}

let track = createTrack('sunset_circuit');
const raceState = createRaceState(track, 0);

const propLoader = new PropLoader();
void propLoader.preloadAll();

const sceneManager = new SceneManager({ container: appRoot });
let builtTrack: BuiltTrack = buildTrackScene(track, propLoader);
sceneManager.scene.add(builtTrack.group);
sceneManager.applyEnvironmentTheme(track.id);

const skillViews = new SkillViews(propLoader);
sceneManager.scene.add(skillViews.group);

const particlePool = new ParticlePool();
sceneManager.scene.add(particlePool.mesh);

const kartLoader = new KartLoader();
const kartViews = new Map<string, KartView>();
for (const racer of raceState.racers) {
  const view = createPlaceholderKart(racer.profile.colorHex);
  view.group.name = `kart-${racer.profile.name.toLowerCase()}`;
  sceneManager.scene.add(view.group);
  kartViews.set(racer.profile.id, view);

  const assetKey = getKartAssetKey(racer.profile.id);
  void kartLoader.loadOne(assetKey).then((loaded) => {
    if (!loaded) return;
    const nodes = kartLoader.cloneKartModel(assetKey);
    if (nodes) {
      view.attachModel(nodes);
    }
  });
}

const audioEngine = new AudioEngine();
const inputSampler = new InputSampler();
const chaseCamera = new ChaseCamera(sceneManager.camera);
chaseCamera.reset(getPlayerEntry(raceState).kart.pose);

let reducedMotion = false;
try {
  reducedMotion = localStorage.getItem(REDUCED_MOTION_KEY) === '1';
} catch {
  reducedMotion = false;
}
chaseCamera.setReducedMotion(reducedMotion);

const roomManager = new RoomManager();
const netSync = new NetSync();

let simAccumulator = 0;
let activeRaceSeq = -1;
let worldSnapSeq = 0;
let hitEventSeq = 0;
let skillReqSeq = 0;
let guestSkillWasPressed = false;
let matchStartedInOnline = false;

// Audio/particle edge-trigger trackers for the local player
let prevCountdownCeil = -1;
let prevRacePhase = '';
let prevPlayerLap = 1;
let prevDriftTier: DriftTier = 0;
let prevBoosting = false;
let prevWrongWayRespawns = 0;
let particleEmitAccum = 0;
const prevRacerDriftTiers: DriftTier[] = [0, 0, 0, 0];
const prevRacerBoostTiers: BoostColorTier[] = ['none', 'none', 'none', 'none'];

const urlRoomId = new URLSearchParams(window.location.search).get('room') ?? '';

const raceHud = new RaceHud(
  appRoot,
  track,
  () => {
    const role = roomManager.getRole();
    if (role === 'offline') {
      restartSoloRace();
    } else if (role === 'host') {
      void startOnlineRaceFromHost();
    }
  },
  () => {
    const role = roomManager.getRole();
    if (role === 'offline') {
      openSoloCharSelect();
    } else if (role === 'host') {
      void returnHostToLobby();
    } else {
      void leaveOnlineToMenu();
    }
  },
  () => audioEngine.toggleMute(),
  (vol) => audioEngine.setVolume(vol),
  () => {
    reducedMotion = !reducedMotion;
    try {
      localStorage.setItem(REDUCED_MOTION_KEY, reducedMotion ? '1' : '0');
    } catch {
      // Ignore storage write errors
    }
    chaseCamera.setReducedMotion(reducedMotion);
    const s = audioEngine.getSettings();
    raceHud.syncAudioAndMotion(s.muted, s.volume, reducedMotion);
  },
);

audioEngine.subscribe((s) => {
  raceHud.syncAudioAndMotion(s.muted, s.volume, reducedMotion);
});

function switchActiveTrack(nextTrackId: TrackId): void {
  if (track.id === nextTrackId) return;
  sceneManager.scene.remove(builtTrack.group);
  builtTrack.dispose();

  track = createTrack(nextTrackId);
  builtTrack = buildTrackScene(track, propLoader);
  sceneManager.scene.add(builtTrack.group);
  sceneManager.applyEnvironmentTheme(track.id);
  raceHud.setTrack(track);

  resetRace(raceState, undefined, track);
  chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
  Object.assign(window, { track });
}

const charSelect = new CharacterSelect(
  appRoot,
  0,
  track.id,
  (previewTrackId) => {
    switchActiveTrack(previewTrackId);
  },
  (selectedSlot, selectedTrackId) => {
    switchActiveTrack(selectedTrackId);
    restartSoloRace(selectedSlot);
  },
);
charSelect.hide();

const lobbyUI = new LobbyUI(appRoot, urlRoomId, {
  onSoloClick: () => {
    lobbyUI.hide();
    raceHud.setNetworkStatus('offline', 1);
    charSelect.show(track.id);
  },
  onCreateRoom: async (playerName) => {
    const code = generateShortRoomCode();
    const self = await roomManager.createHostRoom(code, playerName, 0);
    lobbyUI.showRoom('host', self.roomId, roomManager.getInviteUrl());
    reconcileHostLobbyMatch();
  },
  onJoinRoom: async (roomId, playerName) => {
    const self = await roomManager.joinGuestRoom(roomId, playerName, 1);
    lobbyUI.showRoom('guest', self.roomId, roomManager.getInviteUrl());
    lobbyUI.renderRoomLobby(
      roomManager.getMatchState(),
      roomManager.getPlayers(),
      self.userId,
      'guest',
    );
  },
  onSelectTrack: (trackId) => {
    if (roomManager.getRole() !== 'host') return;
    switchActiveTrack(trackId);
    reconcileHostLobbyMatch();
  },
  onSelectSlot: (slot) => {
    void updateLocalLobbySlot(slot);
  },
  onToggleReady: () => {
    void toggleGuestReady();
  },
  onStartOnlineRace: () => {
    if (roomManager.getRole() === 'host') {
      void startOnlineRaceFromHost();
    }
  },
  onLeaveRoom: () => {
    void leaveOnlineToMenu();
  },
});

const debugHud = new DebugHud(appRoot);

function resetAudioTrackers(): void {
  prevCountdownCeil = -1;
  prevRacePhase = '';
  prevPlayerLap = 1;
  prevDriftTier = 0;
  prevBoosting = false;
  prevWrongWayRespawns = 0;
  prevRacerDriftTiers.fill(0);
  prevRacerBoostTiers.fill('none');
  particlePool.clear();
}

function countHumansInMatch(match: MatchState | null): number {
  if (!match) return 1;
  return match.slots.filter((s) => !s.isBot).length;
}

function buildOnlineSlotsFromPlayers(
  players: Readonly<Record<string, PlayerLobbyState>>,
  prevSlots: readonly MatchSlotAssignment[] | undefined,
): MatchSlotAssignment[] {
  const slots: MatchSlotAssignment[] = RACER_ROSTER.map((r, idx) => ({
    slot: idx,
    racerId: r.id,
    userId: null,
    displayName: `${r.name} (Bot)`,
    isBot: true,
  }));

  const assignedUsers = new Set<string>();

  if (prevSlots) {
    for (const prev of prevSlots) {
      if (!prev.userId) continue;
      const p = players[prev.userId];
      if (!p) continue;
      if (p.slot >= 0 && p.slot < 4 && !slots[p.slot].userId) {
        slots[p.slot] = {
          slot: p.slot,
          racerId: RACER_ROSTER[p.slot].id,
          userId: prev.userId,
          displayName: p.name,
          isBot: false,
        };
        assignedUsers.add(prev.userId);
      }
    }
  }

  for (const [uid, p] of Object.entries(players)) {
    if (assignedUsers.has(uid)) continue;
    let targetSlot = p.slot >= 0 && p.slot < 4 ? p.slot : 0;
    if (slots[targetSlot].userId) {
      const freeIdx = slots.findIndex((s) => !s.userId);
      if (freeIdx === -1) continue;
      targetSlot = freeIdx;
    }
    slots[targetSlot] = {
      slot: targetSlot,
      racerId: RACER_ROSTER[targetSlot].id,
      userId: uid,
      displayName: p.name,
      isBot: false,
    };
    assignedUsers.add(uid);
  }

  return slots;
}

function reconcileHostLobbyMatch(): void {
  if (roomManager.getRole() !== 'host') return;
  const current = roomManager.getMatchState();
  const players = roomManager.getPlayers();
  const self = roomManager.getSelfInfo();
  if (!self) return;

  if (current && current.phase !== 'lobby') {
    lobbyUI.renderRoomLobby(current, players, self.userId, 'host');
    return;
  }

  const nextSlots = buildOnlineSlotsFromPlayers(players, current?.slots);
  const nextMatch: MatchState = {
    phase: 'lobby',
    trackId: track.id,
    countdownTimer: 3.0,
    goBannerTimer: 0,
    raceElapsed: 0,
    raceSeq: current?.raceSeq ?? 0,
    slots: nextSlots,
    standings: current?.standings ?? [],
  };
  void roomManager.setMatchState(nextMatch);
  lobbyUI.renderRoomLobby(nextMatch, players, self.userId, 'host');
}

async function updateLocalLobbySlot(desiredSlot: number): Promise<void> {
  const self = roomManager.getSelfInfo();
  if (!self) return;
  const players = roomManager.getPlayers();
  const current = players[self.userId] ?? {
    userId: self.userId,
    name: lobbyUI.getPlayerName(),
    slot: desiredSlot,
    ready: true,
  };
  const match = roomManager.getMatchState();
  const taken = match?.slots[desiredSlot]?.userId;
  if (taken && taken !== self.userId) return;

  await roomManager.setLocalPlayerProfile({
    ...current,
    slot: desiredSlot,
  });
  if (roomManager.getRole() === 'host') {
    reconcileHostLobbyMatch();
  }
}

async function toggleGuestReady(): Promise<void> {
  const self = roomManager.getSelfInfo();
  if (!self) return;
  const current = roomManager.getPlayers()[self.userId];
  if (!current) return;
  await roomManager.setLocalPlayerProfile({
    ...current,
    ready: !current.ready,
  });
}

async function startOnlineRaceFromHost(): Promise<void> {
  const self = roomManager.getSelfInfo();
  if (!self || roomManager.getRole() !== 'host') return;
  const current = roomManager.getMatchState();
  const slots = buildOnlineSlotsFromPlayers(roomManager.getPlayers(), current?.slots);
  const hostSlot = Math.max(
    0,
    slots.findIndex((s) => s.userId === self.userId),
  );

  resetRace(raceState, hostSlot, track);
  configureOnlineSlots(
    raceState,
    slots.map((s) => ({
      slot: s.slot,
      isBot: s.isBot,
      isRemoteHuman: !s.isBot && s.slot !== hostSlot,
      userId: s.userId,
      displayName: s.displayName,
    })),
    hostSlot,
  );
  netSync.reset();
  raceHud.reset();
  resetAudioTrackers();
  raceHud.setNetworkStatus('host', slots.filter((s) => !s.isBot).length);
  chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
  simAccumulator = 0;
  matchStartedInOnline = true;
  lobbyUI.hide();
  charSelect.hide();

  const nextMatch: MatchState = {
    phase: 'countdown',
    trackId: track.id,
    countdownTimer: raceState.countdownTimer,
    goBannerTimer: 0,
    raceElapsed: 0,
    raceSeq: (current?.raceSeq ?? 0) + 1,
    slots,
    standings: raceState.racers.map((r, idx) => ({
      slot: idx,
      racerId: r.profile.id,
      rank: r.rank,
      completedLaps: r.completedLaps,
      currentLap: r.currentLap,
      finished: r.finished,
      finishTime: r.finishTime,
    })),
  };
  activeRaceSeq = nextMatch.raceSeq;
  await roomManager.setMatchState(nextMatch);
}

async function returnHostToLobby(): Promise<void> {
  const self = roomManager.getSelfInfo();
  if (!self || roomManager.getRole() !== 'host') return;
  const current = roomManager.getMatchState();
  matchStartedInOnline = false;
  resetAudioTrackers();
  const slots = buildOnlineSlotsFromPlayers(roomManager.getPlayers(), current?.slots);
  const nextMatch: MatchState = {
    phase: 'lobby',
    trackId: track.id,
    countdownTimer: 3.0,
    goBannerTimer: 0,
    raceElapsed: 0,
    raceSeq: current?.raceSeq ?? 0,
    slots,
    standings: [],
  };
  await roomManager.setMatchState(nextMatch);
  lobbyUI.showRoom('host', self.roomId, roomManager.getInviteUrl());
  lobbyUI.renderRoomLobby(nextMatch, roomManager.getPlayers(), self.userId, 'host');
}

async function leaveOnlineToMenu(): Promise<void> {
  matchStartedInOnline = false;
  activeRaceSeq = -1;
  netSync.reset();
  await roomManager.leave();
  resetRace(raceState, 0, track);
  raceHud.reset();
  resetAudioTrackers();
  raceHud.setNetworkStatus('offline', 1);
  chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
  lobbyUI.showMenu();
}

function applyMatchStateOnGuest(match: MatchState): void {
  const self = roomManager.getSelfInfo();
  if (!self) return;

  if (match.trackId && match.trackId !== track.id) {
    switchActiveTrack(match.trackId);
  }

  if (match.phase === 'lobby') {
    if (matchStartedInOnline) {
      matchStartedInOnline = false;
      resetAudioTrackers();
      lobbyUI.showRoom('guest', self.roomId, roomManager.getInviteUrl());
    }
    lobbyUI.renderRoomLobby(match, roomManager.getPlayers(), self.userId, 'guest');
    return;
  }

  if (match.raceSeq !== activeRaceSeq) {
    activeRaceSeq = match.raceSeq;
    matchStartedInOnline = true;
    const guestSlot = Math.max(
      0,
      match.slots.findIndex((s) => s.userId === self.userId),
    );
    resetRace(raceState, guestSlot, track);
    configureOnlineSlots(
      raceState,
      match.slots.map((s) => ({
        slot: s.slot,
        isBot: s.isBot,
        isRemoteHuman: s.slot !== guestSlot,
        userId: s.userId,
        displayName: s.displayName,
      })),
      guestSlot,
    );
    netSync.reset();
    raceHud.reset();
    resetAudioTrackers();
    raceHud.setNetworkStatus('guest', countHumansInMatch(match));
    chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
    simAccumulator = 0;
    guestSkillWasPressed = false;
    lobbyUI.hide();
    charSelect.hide();
  }

  raceState.phase = match.phase;
  raceState.countdownTimer = match.countdownTimer;
  raceState.goBannerTimer = match.goBannerTimer;
  raceState.raceElapsed = match.raceElapsed;
  raceHud.setNetworkStatus('guest', countHumansInMatch(match));
}

function applyWorldSnapOnGuest(snap: WorldSnapMsg): void {
  const rxMs = performance.now();
  for (const botPose of snap.bots) {
    if (botPose.slot !== raceState.playerSlot) {
      netSync.pushRemotePose(botPose, rxMs);
    }
  }

  raceState.phase = snap.phase === 'lobby' ? 'countdown' : snap.phase;
  raceState.countdownTimer = snap.countdownTimer;
  raceState.goBannerTimer = snap.goBannerTimer;
  raceState.raceElapsed = snap.raceElapsed;

  raceState.skillWorld.orbs.length = 0;
  for (const o of snap.orbs) {
    raceState.skillWorld.orbs.push({
      id: o.id,
      ownerId: o.ownerId,
      targetId: o.targetId,
      s: o.s,
      t: o.s / Math.max(1, raceState.track.totalLength),
      lateralOffset: o.lat,
      position: { x: o.x, y: o.y, z: o.z },
      remainingLife: o.life,
      armDelay: 0,
    });
  }

  raceState.skillWorld.mines.length = 0;
  for (const m of snap.mines) {
    raceState.skillWorld.mines.push({
      id: m.id,
      ownerId: m.ownerId,
      s: m.s,
      lateralOffset: m.lat,
      position: { x: m.x, y: m.y, z: m.z },
      remainingLife: m.life,
      armDelay: 0,
    });
  }

  raceState.skillWorld.pulses.length = 0;
  for (const p of snap.pulses) {
    raceState.skillWorld.pulses.push({
      id: p.id,
      center: { x: p.x, y: p.y, z: p.z },
      radius: p.radius,
      maxRadius: p.maxRadius,
      remainingLife: p.life,
      maxLife: p.maxLife,
      colorHex: p.colorHex,
    });
  }

  for (const st of snap.standings) {
    const racer = raceState.racers[st.slot];
    if (!racer) continue;
    racer.rank = st.rank;
    racer.completedLaps = st.completedLaps;
    racer.currentLap = st.currentLap;
    racer.finished = st.finished;
    racer.finishTime = st.finishTime;
  }

  const localSlot = raceState.playerSlot;
  const authCd = snap.cooldowns[localSlot];
  if (authCd !== undefined) {
    const localKart = getPlayerEntry(raceState).kart;
    if (Math.abs(localKart.skillCooldown - authCd) > 0.35) {
      localKart.skillCooldown = authCd;
    }
  }
}

function handleLocalFeedbackEvents(events: readonly SkillEvent[]): void {
  if (events.length === 0) return;
  raceHud.handleSkillEvents(events, raceState.playerId);
  for (const ev of events) {
    const involvesPlayer =
      ev.racerId === raceState.playerId || ev.targetId === raceState.playerId;

    if (ev.type === 'orb_hit') {
      particlePool.spawnBurst(ev.position.x, ev.position.y, ev.position.z, 0x00f5ff, 16, 11);
    } else if (ev.type === 'mine_hit') {
      particlePool.spawnBurst(ev.position.x, ev.position.y, ev.position.z, 0xc084fc, 16, 11);
    } else if (ev.type === 'shield_block' || ev.type === 'shield_activate') {
      particlePool.spawnBurst(ev.position.x, ev.position.y, ev.position.z, 0x10b981, 14, 10);
    } else if (ev.type === 'energy_pad' && ev.racerId === raceState.playerId) {
      particlePool.spawnBurst(ev.position.x, ev.position.y, ev.position.z, 0xa855f7, 10, 8);
    }

    if (involvesPlayer) {
      audioEngine.playSkillSfx(ev.type);
    }

    if (ev.type === 'dash' && ev.racerId === raceState.playerId) {
      chaseCamera.addTrauma(0.32);
    } else if (
      (ev.type === 'orb_hit' || ev.type === 'mine_hit' || ev.type === 'knockback') &&
      ev.targetId === raceState.playerId
    ) {
      chaseCamera.addTrauma(0.68);
      raceHud.triggerHitFlash();
    } else if (
      (ev.type === 'shield_activate' || ev.type === 'shield_block') &&
      ev.racerId === raceState.playerId
    ) {
      chaseCamera.addTrauma((ev.hitCount ?? 0) > 0 ? 0.45 : 0.25);
    }
  }
}

function forwardHostSkillEventsToGuests(events: readonly SkillEvent[]): void {
  if (roomManager.getRole() !== 'host') return;
  for (const ev of events) {
    if (ev.type === 'dash') {
      const caster = raceState.racers.find((r) => r.profile.id === ev.racerId);
      if (caster && caster.isRemoteHuman && caster.remoteUserId) {
        roomManager.sendHitEvent(
          {
            seq: ++hitEventSeq,
            kind: 'dash_approved',
            targetSlot: raceState.racers.indexOf(caster),
            sourceId: ev.racerId,
            spinoutDuration: 0,
            impulseX: 0,
            impulseZ: 0,
            hopVel: 0,
            speedFactor: 1,
            hitCount: 0,
            cooldownSeconds: caster.kart.skillCooldown,
          },
          caster.remoteUserId,
        );
      }
      continue;
    }

    if (ev.type === 'energy_pad') {
      const target = raceState.racers.find((r) => r.profile.id === ev.racerId);
      if (target && target.isRemoteHuman && target.remoteUserId) {
        roomManager.sendHitEvent(
          {
            seq: ++hitEventSeq,
            kind: 'energy_pad',
            targetSlot: raceState.racers.indexOf(target),
            sourceId: ev.racerId,
            spinoutDuration: 0,
            impulseX: 0,
            impulseZ: 0,
            hopVel: 0,
            speedFactor: 1,
            hitCount: 0,
            cooldownSeconds: target.kart.skillCooldown,
          },
          target.remoteUserId,
        );
      }
      continue;
    }

    if (ev.type === 'shield_block') {
      const defender = raceState.racers.find((r) => r.profile.id === ev.racerId);
      if (defender && defender.isRemoteHuman && defender.remoteUserId) {
        roomManager.sendHitEvent(
          {
            seq: ++hitEventSeq,
            kind: 'shield_block',
            targetSlot: raceState.racers.indexOf(defender),
            sourceId: ev.targetId ?? '',
            spinoutDuration: 0,
            impulseX: 0,
            impulseZ: 0,
            hopVel: 0,
            speedFactor: 1,
            hitCount: ev.hitCount ?? 0,
            cooldownSeconds: defender.kart.skillCooldown,
          },
          defender.remoteUserId,
        );
      }
      continue;
    }

    if (ev.type === 'orb_hit' || ev.type === 'mine_hit' || ev.type === 'knockback') {
      if (!ev.targetId) continue;
      const victim = raceState.racers.find((r) => r.profile.id === ev.targetId);
      if (victim && victim.isRemoteHuman && victim.remoteUserId) {
        roomManager.sendHitEvent(
          {
            seq: ++hitEventSeq,
            kind: ev.type,
            targetSlot: raceState.racers.indexOf(victim),
            sourceId: ev.racerId,
            spinoutDuration: ev.type === 'knockback' ? 0 : 1.2,
            impulseX: ev.impulseX ?? 0,
            impulseZ: ev.impulseZ ?? 0,
            hopVel: ev.type === 'knockback' ? 5.2 : 0,
            speedFactor: ev.type === 'knockback' ? 0.75 : 0.45,
            hitCount: 0,
            cooldownSeconds: victim.kart.skillCooldown,
          },
          victim.remoteUserId,
        );
      }
    }
  }
}

roomManager.setCallbacks({
  onPlayersChanged: (players) => {
    const role = roomManager.getRole();
    const self = roomManager.getSelfInfo();
    if (!self) return;
    if (role === 'host') {
      reconcileHostLobbyMatch();
    } else if (role === 'guest') {
      lobbyUI.renderRoomLobby(roomManager.getMatchState(), players, self.userId, 'guest');
    }
  },
  onMatchStateChanged: (match) => {
    if (roomManager.getRole() === 'guest') {
      applyMatchStateOnGuest(match);
    }
  },
  onKartPose: (msg, userId) => {
    const role = roomManager.getRole();
    if (role === 'host') {
      const slotEntry = raceState.racers[msg.slot];
      if (!slotEntry || slotEntry.remoteUserId !== userId) return;
      netSync.pushRemotePose(msg, performance.now());
      applyRemoteKartSnapshot(slotEntry, track, msg, 1 / 20);
      slotEntry.kart.skillCooldown = Math.max(0, slotEntry.kart.skillCooldown);
    } else if (role === 'guest') {
      if (msg.slot !== raceState.playerSlot) {
        netSync.pushRemotePose(msg, performance.now());
      }
    }
  },
  onSkillReq: (msg, userId) => {
    if (roomManager.getRole() !== 'host') return;
    const racer = raceState.racers[msg.slot];
    if (!racer || racer.remoteUserId !== userId) return;
    if (raceState.phase !== 'racing') return;
    tryActivateSkill(raceState.skillWorld, racer, raceState.racers, track);
  },
  onWorldSnap: (snap) => {
    if (roomManager.getRole() === 'guest') {
      applyWorldSnapOnGuest(snap);
    }
  },
  onHitEvent: (hit) => {
    if (roomManager.getRole() !== 'guest') return;
    if (hit.targetSlot !== raceState.playerSlot) return;
    const localPlayer = getPlayerEntry(raceState);
    applyHitEventToKart(localPlayer.kart, hit);

    if (hit.kind === 'dash_approved') {
      raceHud.pushAlert('TURBO DASH!', 'good', 1.4);
      chaseCamera.addTrauma(0.32);
      audioEngine.playSkillSfx('dash');
      particlePool.spawnBurst(localPlayer.kart.pose.position.x, localPlayer.kart.pose.position.y, localPlayer.kart.pose.position.z, 0xff453a, 12, 9);
    } else if (hit.kind === 'shield_block') {
      raceHud.pushAlert(
        hit.hitCount > 0 ? `SHIELD BLOCKED! HIT x${hit.hitCount}` : 'SHIELD BLOCKED!',
        'good',
        1.8,
      );
      chaseCamera.addTrauma(0.45);
      audioEngine.playSkillSfx('shield_block');
      particlePool.spawnBurst(localPlayer.kart.pose.position.x, localPlayer.kart.pose.position.y, localPlayer.kart.pose.position.z, 0x10b981, 16, 10);
    } else if (hit.kind === 'knockback') {
      raceHud.pushAlert('KNOCKED BACK!', 'warn', 1.5);
      chaseCamera.addTrauma(0.68);
      raceHud.triggerHitFlash();
      audioEngine.playSkillSfx('knockback');
    } else if (hit.kind === 'orb_hit') {
      raceHud.pushAlert('HIT BY HOMING ORB!', 'warn', 1.6);
      chaseCamera.addTrauma(0.68);
      raceHud.triggerHitFlash();
      audioEngine.playSkillSfx('orb_hit');
      particlePool.spawnBurst(localPlayer.kart.pose.position.x, localPlayer.kart.pose.position.y, localPlayer.kart.pose.position.z, 0x00f5ff, 16, 11);
    } else if (hit.kind === 'mine_hit') {
      raceHud.pushAlert('SHOCK MINE HIT!', 'warn', 1.6);
      chaseCamera.addTrauma(0.68);
      raceHud.triggerHitFlash();
      audioEngine.playSkillSfx('mine_hit');
      particlePool.spawnBurst(localPlayer.kart.pose.position.x, localPlayer.kart.pose.position.y, localPlayer.kart.pose.position.z, 0xc084fc, 16, 11);
    } else if (hit.kind === 'energy_pad') {
      raceHud.pushAlert('ENERGY PAD (-3.0s)', 'info', 1.1);
      audioEngine.playSkillSfx('energy_pad');
    }
  },
  onUserLeave: (userId) => {
    if (roomManager.getRole() !== 'host') return;
    const current = roomManager.getMatchState();
    if (!current) return;

    if (current.phase === 'lobby') {
      reconcileHostLobbyMatch();
      return;
    }

    const slotsCopy = current.slots.map((s) => ({ ...s }));
    const freedSlot = reassignDisconnectedSlotToBot(
      slotsCopy,
      userId,
      RACER_ROSTER.map((r) => r.name),
    );
    if (freedSlot !== -1) {
      handOffSlotToBot(raceState, freedSlot);
      netSync.clearSlot(freedSlot);
      const updated: MatchState = {
        ...current,
        slots: slotsCopy,
      };
      void roomManager.setMatchState(updated);
      raceHud.setNetworkStatus('host', countHumansInMatch(updated));
      raceHud.pushAlert(
        `${RACER_ROSTER[freedSlot].name} left — AI Bot took over`,
        'info',
        2.2,
      );
    }
  },
  onError: (err) => {
    const readable =
      err.code === 'room-full'
        ? 'Room is full (max 4 players).'
        : `Network error (${err.code}): ${err.message}`;
    lobbyUI.showError(readable);
    if (err.code === 'room-full') {
      void leaveOnlineToMenu();
    }
  },
});

function restartSoloRace(nextPlayerSlot?: number): void {
  resetRace(raceState, nextPlayerSlot, track);
  netSync.reset();
  raceHud.reset();
  resetAudioTrackers();
  raceHud.setNetworkStatus('offline', 1);
  chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
  simAccumulator = 0;
}

function openSoloCharSelect(): void {
  resetRace(raceState, undefined, track);
  netSync.reset();
  raceHud.reset();
  resetAudioTrackers();
  chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
  simAccumulator = 0;
  charSelect.show(track.id);
}

const scratchExL = new Vector3();
const scratchExR = new Vector3();

function getBoostParticleColor(tier: BoostColorTier): number {
  switch (tier) {
    case 'dash':
      return 0xff453a;
    case 'pad':
      return 0x00f5ff;
    case 'purple':
      return 0xd946ef;
    case 'orange':
      return 0xf97316;
    case 'blue':
      return 0x38bdf8;
    default:
      return 0xffaa00;
  }
}

function checkRacerVfxTransitions(): void {
  for (let idx = 0; idx < raceState.racers.length; idx++) {
    const r = raceState.racers[idx];
    const k = r.kart;
    const pos = k.pose.position;
    const fwd = forwardFromYaw(k.pose.yaw);
    const right = rightFromYaw(k.pose.yaw);
    const view = kartViews.get(r.profile.id);
    const hasExhaust = view ? view.getExhaustWorldPositions(scratchExL, scratchExR) : false;

    const currDriftTier: DriftTier = k.isDrifting ? k.driftTier : 0;
    const prevDT = prevRacerDriftTiers[idx] ?? 0;
    if (currDriftTier > prevDT) {
      const burstColor =
        currDriftTier === 3 ? 0xc084fc : currDriftTier === 2 ? 0xf97316 : 0x38bdf8;
      const burstCount = currDriftTier === 3 ? 10 : currDriftTier === 2 ? 8 : 6;
      for (const side of [-1, 1] as const) {
        const anchor = hasExhaust ? (side < 0 ? scratchExL : scratchExR) : null;
        const bx = anchor ? anchor.x + right.x * side * 0.36 : pos.x + right.x * side * 0.78 - fwd.x * 0.75;
        const by = anchor ? Math.max(pos.y + 0.14, anchor.y - 0.18) : pos.y + 0.16;
        const bz = anchor ? anchor.z + right.z * side * 0.36 : pos.z + right.z * side * 0.78 - fwd.z * 0.75;
        particlePool.spawnBurst(bx, by, bz, burstColor, burstCount, 6.5 + currDriftTier * 1.5);
      }
    }
    prevRacerDriftTiers[idx] = currDriftTier;

    const currBoostTier: BoostColorTier =
      k.dashTimer > 0 ? 'dash' : k.boostTimer > 0 ? k.boostColorTier : 'none';
    const prevBT = prevRacerBoostTiers[idx] ?? 'none';
    if (currBoostTier === 'purple' && prevBT !== 'purple') {
      if (hasExhaust) {
        particlePool.spawnExhaustShockRing(
          scratchExL.x,
          scratchExL.y,
          scratchExL.z,
          right.x,
          right.z,
          fwd.x,
          fwd.z,
          0xf0abfc,
          10,
        );
        particlePool.spawnExhaustShockRing(
          scratchExR.x,
          scratchExR.y,
          scratchExR.z,
          right.x,
          right.z,
          fwd.x,
          fwd.z,
          0xf0abfc,
          10,
        );
      }
    }
    prevRacerBoostTiers[idx] = currBoostTier;
  }
}

function emitKartParticles(): void {
  for (const r of raceState.racers) {
    const k = r.kart;
    const pos = k.pose.position;
    const fwd = forwardFromYaw(k.pose.yaw);
    const right = rightFromYaw(k.pose.yaw);
    const view = kartViews.get(r.profile.id);
    const hasExhaust = view ? view.getExhaustWorldPositions(scratchExL, scratchExR) : false;

    if (k.isDrifting && Math.abs(k.speed) > 12) {
      const sparkColor =
        k.driftTier === 3
          ? 0xc084fc
          : k.driftTier === 2
            ? 0xf97316
            : k.driftTier === 1
              ? 0x38bdf8
              : 0xd1d5db;
      const streamCount = k.driftTier === 3 ? 3 : k.driftTier === 2 ? 2 : 1;
      const sparkSize = k.driftTier === 3 ? 1.25 : k.driftTier === 2 ? 1.08 : k.driftTier === 1 ? 0.92 : 0.7;

      for (const side of [-1, 1] as const) {
        const anchor = hasExhaust ? (side < 0 ? scratchExL : scratchExR) : null;
        const wx = anchor ? anchor.x + right.x * side * 0.34 : pos.x + right.x * side * 0.76 - fwd.x * 0.75;
        const wy = anchor ? Math.max(pos.y + 0.12, anchor.y - 0.18) : pos.y + 0.14;
        const wz = anchor ? anchor.z + right.z * side * 0.34 : pos.z + right.z * side * 0.76 - fwd.z * 0.75;
        for (let c = 0; c < streamCount; c++) {
          const col = k.driftTier === 3 && c === 0 ? 0xffffff : sparkColor;
          particlePool.spawn(
            wx + (Math.random() - 0.5) * 0.16,
            wy + (Math.random() - 0.5) * 0.08,
            wz + (Math.random() - 0.5) * 0.16,
            -fwd.x * (4 + k.driftTier * 1.4) + (Math.random() - 0.5) * 3.5,
            1.4 + Math.random() * 2.4,
            -fwd.z * (4 + k.driftTier * 1.4) + (Math.random() - 0.5) * 3.5,
            col,
            sparkSize,
            0.12,
            0.24 + k.driftTier * 0.04,
            -8,
          );
        }
      }
    }

    if (k.boostTimer > 0 || k.dashTimer > 0) {
      const activeTier: BoostColorTier =
        k.dashTimer > 0
          ? 'dash'
          : k.boostColorTier !== 'none'
            ? k.boostColorTier
            : k.onBoostPad
              ? 'pad'
              : 'blue';
      const trailColor = getBoostParticleColor(activeTier);
      const streakScale = activeTier === 'purple' || activeTier === 'dash' ? 1.3 : activeTier === 'orange' ? 1.15 : 0.95;

      if (hasExhaust) {
        for (const anchor of [scratchExL, scratchExR]) {
          particlePool.spawn(
            anchor.x + (Math.random() - 0.5) * 0.12,
            anchor.y + (Math.random() - 0.5) * 0.08,
            anchor.z + (Math.random() - 0.5) * 0.12,
            -fwd.x * 7,
            0.4 + Math.random() * 1.1,
            -fwd.z * 7,
            trailColor,
            streakScale,
            0.1,
            0.24,
            0,
          );
        }
      } else {
        const exX = pos.x - fwd.x * 1.25;
        const exY = pos.y + 0.45;
        const exZ = pos.z - fwd.z * 1.25;
        particlePool.spawn(
          exX + (Math.random() - 0.5) * 0.35,
          exY,
          exZ + (Math.random() - 0.5) * 0.35,
          -fwd.x * 7,
          0.4 + Math.random() * 1.1,
          -fwd.z * 7,
          trailColor,
          streakScale,
          0.1,
          0.24,
          0,
        );
      }
    }
  }
}

Object.assign(window, {
  raceState,
  track,
  roomManager,
  netSync,
  audioEngine,
  particlePool,
  vehicleTuning: DEFAULT_VEHICLE_TUNING,
});

sceneManager.start((dt, elapsed) => {
  const inModal = charSelect.isVisible() || lobbyUI.isVisible();
  const netRole = roomManager.getRole();

  if (!inModal && inputSampler.consumeResetPressed()) {
    if (netRole === 'offline') {
      restartSoloRace();
    } else if (netRole === 'host') {
      void startOnlineRaceFromHost();
    }
  } else if (inModal) {
    inputSampler.consumeResetPressed();
  }

  const input = inModal
    ? { throttle: 0, brake: 0, steer: 0, drift: false, skill: false }
    : inputSampler.sample();

  if (!inModal) {
    if (netRole === 'guest') {
      const skillPressed = input.skill && !guestSkillWasPressed;
      guestSkillWasPressed = input.skill;
      if (skillPressed && raceState.phase === 'racing') {
        const localPlayer = getPlayerEntry(raceState);
        if (localPlayer.kart.skillCooldown <= 0 && localPlayer.kart.spinoutTimer <= 0) {
          roomManager.sendSkillReq({
            slot: raceState.playerSlot,
            seq: ++skillReqSeq,
          });
        }
      }
    }

    const prevPhase = raceState.phase;
    simAccumulator = Math.min(
      simAccumulator + dt,
      SIM_FIXED_DT * MAX_SIM_SUBSTEPS,
    );

    while (simAccumulator >= SIM_FIXED_DT) {
      stepRace(raceState, input, SIM_FIXED_DT, {
        isGuestClient: netRole === 'guest',
      });
      simAccumulator -= SIM_FIXED_DT;
    }

    if (netRole !== 'guest') {
      const events = consumeSkillEvents(raceState);
      handleLocalFeedbackEvents(events);
      if (netRole === 'host') {
        forwardHostSkillEventsToGuests(events);
        if (raceState.phase !== prevPhase) {
          const curMatch = roomManager.getMatchState();
          if (curMatch) {
            void roomManager.setMatchState({
              ...curMatch,
              phase: raceState.phase,
              countdownTimer: raceState.countdownTimer,
              goBannerTimer: raceState.goBannerTimer,
              raceElapsed: raceState.raceElapsed,
            });
          }
        }
      }
    }

    const player = getPlayerEntry(raceState);
    if (raceState.phase === 'countdown') {
      const ceil = Math.max(1, Math.ceil(raceState.countdownTimer));
      if (ceil !== prevCountdownCeil) {
        prevCountdownCeil = ceil;
        audioEngine.playCountdownBeep(false);
      }
    } else if (raceState.phase === 'racing' && prevRacePhase === 'countdown') {
      audioEngine.playCountdownBeep(true);
    }

    if (raceState.phase === 'finished' && prevRacePhase !== 'finished') {
      audioEngine.playFinishFanfare(player.rank === 1);
    }
    prevRacePhase = raceState.phase;

    if (player.currentLap !== prevPlayerLap) {
      if (player.currentLap > prevPlayerLap && raceState.phase === 'racing') {
        audioEngine.playLapChime(player.currentLap === 3);
      }
      prevPlayerLap = player.currentLap;
    }

    if (player.kart.driftTier > prevDriftTier) {
      audioEngine.playDriftTierChime(player.kart.driftTier as 1 | 2 | 3);
    }
    prevDriftTier = player.kart.driftTier;

    const isBoostingNow = player.kart.boostTimer > 0 || player.kart.dashTimer > 0;
    if (isBoostingNow && !prevBoosting) {
      audioEngine.playBoostWhoosh(player.kart.dashTimer > 0);
    }
    prevBoosting = isBoostingNow;

    for (const orb of raceState.skillWorld.orbs) {
      if (orb.targetId === raceState.playerId) {
        audioEngine.playOrbWarning();
        break;
      }
    }

    if (raceState.phase === 'racing' && player.kart.isWrongWay) {
      audioEngine.playWrongWayBeep();
    }
    if (player.kart.wrongWayRespawnCount > prevWrongWayRespawns) {
      prevWrongWayRespawns = player.kart.wrongWayRespawnCount;
      chaseCamera.reset(player.kart.pose);
      audioEngine.playWrongWayRespawn();
    } else if (player.kart.wrongWayRespawnCount < prevWrongWayRespawns) {
      prevWrongWayRespawns = player.kart.wrongWayRespawnCount;
    }

    audioEngine.updateContinuous({
      active: raceState.phase === 'countdown' || raceState.phase === 'racing',
      speed: player.kart.speed,
      isDrifting: player.kart.isDrifting,
      isBoosting: isBoostingNow,
      isOffRoad: player.kart.isOffRoad,
    });

    if (raceState.phase === 'racing' || raceState.phase === 'finished') {
      checkRacerVfxTransitions();
    }

    particleEmitAccum += dt;
    if (particleEmitAccum >= 0.033) {
      particleEmitAccum = 0;
      if (raceState.phase === 'racing' || raceState.phase === 'finished') {
        emitKartParticles();
      }
    }

    const nowMs = performance.now();
    if (netRole !== 'offline' && netSync.shouldSendLocalPose(nowMs)) {
      const localPlayer = getPlayerEntry(raceState);
      const seq = netSync.nextLocalSeq();
      const poseMsg = serializeKartPose(
        raceState.playerSlot,
        seq,
        localPlayer.kart,
        localPlayer.currentLap,
        localPlayer.nextCheckpoint,
      );
      roomManager.sendKartPose(poseMsg);

      if (netRole === 'host') {
        updateRankings(raceState);
        const snap: WorldSnapMsg = {
          seq: ++worldSnapSeq,
          phase: raceState.phase,
          countdownTimer: Number(raceState.countdownTimer.toFixed(3)),
          goBannerTimer: Number(raceState.goBannerTimer.toFixed(3)),
          raceElapsed: Number(raceState.raceElapsed.toFixed(3)),
          bots: raceState.racers
            .map((r, idx) => ({ r, idx }))
            .filter(({ r }) => r.isBot)
            .map(({ r, idx }) =>
              serializeKartPose(
                idx,
                worldSnapSeq,
                r.kart,
                r.currentLap,
                r.nextCheckpoint,
              ),
            ),
          orbs: raceState.skillWorld.orbs.map((o) => ({
            id: o.id,
            ownerId: o.ownerId,
            targetId: o.targetId,
            s: Number(o.s.toFixed(2)),
            lat: Number(o.lateralOffset.toFixed(2)),
            x: Number(o.position.x.toFixed(2)),
            y: Number(o.position.y.toFixed(2)),
            z: Number(o.position.z.toFixed(2)),
            life: Number(o.remainingLife.toFixed(2)),
          })),
          mines: raceState.skillWorld.mines.map((m) => ({
            id: m.id,
            ownerId: m.ownerId,
            s: Number(m.s.toFixed(2)),
            lat: Number(m.lateralOffset.toFixed(2)),
            x: Number(m.position.x.toFixed(2)),
            y: Number(m.position.y.toFixed(2)),
            z: Number(m.position.z.toFixed(2)),
            life: Number(m.remainingLife.toFixed(2)),
          })),
          pulses: raceState.skillWorld.pulses.map((p) => ({
            id: p.id,
            x: Number(p.center.x.toFixed(2)),
            y: Number(p.center.y.toFixed(2)),
            z: Number(p.center.z.toFixed(2)),
            radius: Number(p.radius.toFixed(2)),
            maxRadius: p.maxRadius,
            life: Number(p.remainingLife.toFixed(2)),
            maxLife: p.maxLife,
            colorHex: p.colorHex,
          })),
          standings: raceState.racers.map((r, idx) => ({
            slot: idx,
            racerId: r.profile.id,
            rank: r.rank,
            completedLaps: r.completedLaps,
            currentLap: r.currentLap,
            finished: r.finished,
            finishTime: r.finishTime !== null ? Number(r.finishTime.toFixed(3)) : null,
          })),
          cooldowns: raceState.racers.map((r) => Number(r.kart.skillCooldown.toFixed(2))),
        };
        roomManager.sendWorldSnap(snap);
      }
    }
  } else {
    audioEngine.updateContinuous({
      active: false,
      speed: 0,
      isDrifting: false,
      isBoosting: false,
      isOffRoad: false,
    });
  }

  particlePool.update(dt);

  const alpha = inModal ? 0 : simAccumulator / SIM_FIXED_DT;
  const nowMs = performance.now();
  for (let idx = 0; idx < raceState.racers.length; idx++) {
    const racer = raceState.racers[idx];
    const view = kartViews.get(racer.profile.id);
    if (!view) continue;

    let pose: KartPose;
    if (!inModal && racer.isRemoteHuman) {
      const sampled = netSync.sampleRemotePose(idx, nowMs);
      if (sampled) {
        pose = sampled.pose;
        racer.kart.steerVisual = sampled.meta.steer;
        racer.kart.wheelSpin += (sampled.meta.speed * dt) / 0.28;
        racer.kart.driftTier = sampled.meta.driftTier;
        racer.kart.isDrifting = sampled.meta.isDrifting;
        racer.kart.boostTimer = sampled.meta.boostTimer;
        racer.kart.dashTimer = sampled.meta.dashTimer;
        racer.kart.shieldTimer = sampled.meta.shieldTimer;
        racer.kart.spinoutTimer = sampled.meta.spinoutTimer;
        racer.kart.spinoutVisualAngle = sampled.meta.spinoutVisualAngle;
        racer.kart.pose.position = { ...pose.position };
        racer.kart.pose.yaw = pose.yaw;
      } else {
        pose = interpolateKartPose(racer.kart, alpha);
      }
    } else {
      pose = interpolateKartPose(racer.kart, alpha);
    }

    view.sync(pose, racer.kart, elapsed);
  }
  builtTrack.update(elapsed);
  skillViews.sync(raceState.skillWorld, elapsed);

  const player = getPlayerEntry(raceState);
  const playerRenderPose = interpolateKartPose(player.kart, alpha);

  sceneManager.setShadowTarget(
    playerRenderPose.position.x,
    playerRenderPose.position.y,
    playerRenderPose.position.z,
  );
  chaseCamera.update(
    playerRenderPose,
    player.kart.speed,
    player.kart.boostTimer > 0 || player.kart.dashTimer > 0,
    dt,
  );

  raceHud.update(raceState, dt);
  debugHud.update({
    dt,
    renderer: sceneManager.renderer,
    race: raceState,
    input,
    netStats: roomManager.getRateStats(nowMs),
  });
});

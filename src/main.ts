import './style.css';
import { Vector3 } from 'three';
import { AudioEngine } from './audio/AudioEngine.ts';
import {
  ALL_CHARACTERS,
  buildSoloLineup,
  characterIdFromRacerId,
  COUNTDOWN_DURATION,
  DEFAULT_LINEUP,
  MAX_RACERS,
  normalizeLineup,
  RACER_ROSTER,
  type CharacterId,
  type LineupTuple,
} from './config/raceConfig.ts';
import { SettingsStore } from './config/settings.ts';
import { getSkillStartLockRemaining } from './config/skills.ts';
import { TRACKS_BY_ID, type TrackId } from './config/tracks.ts';
import {
  DEFAULT_VEHICLE_TUNING,
  MAX_SIM_SUBSTEPS,
  SIM_FIXED_DT,
} from './config/vehicleTuning.ts';
import { InputSampler } from './input/InputSampler.ts';
import {
  buildTournamentRosterFromSeats,
  canAcceptUserInMatch,
  reconcileHostLobbySeats,
  type LobbyClaimOverride,
} from './net/LobbyRoster.ts';
import {
  applyHitEventToKart,
  NetSync,
  reassignDisconnectedSlotToBot,
  serializeKartPose,
} from './net/NetSync.ts';
import type {
  LobbyClaimMsg,
  MatchMode,
  MatchState,
  RoundReadyMsg,
  WireBlink,
  WorldSnapMsg,
} from './net/Protocol.ts';
import { generateShortRoomCode, RoomManager } from './net/RoomManager.ts';
import { ChaseCamera } from './render/ChaseCamera.ts';
import { getKartAssetKey, KartLoader } from './render/KartLoader.ts';
import { createPlaceholderKart, type KartView } from './render/KartMesh.ts';
import { MenuCamera } from './render/MenuCamera.ts';
import { ParticlePool } from './render/ParticlePool.ts';
import { PropLoader } from './render/PropLoader.ts';
import { SceneManager } from './render/SceneManager.ts';
import { SkillViews } from './render/SkillViews.ts';
import { buildTrackScene, type BuiltTrack } from './render/TrackBuilder.ts';
import {
  createChaosShowcaseState,
  getChaosCameraTarget,
  stepChaosShowcase,
  type ChaosShowcaseState,
} from './sim/ChaosShowcaseAI.ts';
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
import {
  advanceToNextRound,
  applyTournamentSnapshot,
  createTournamentState,
  getCurrentTournamentTrack,
  getNextRoundGridOrder,
  getNextRoundGridSlotOrder,
  isTournamentComplete,
  markTournamentSeatDisconnected,
  recordRoundResult,
  serializeTournamentSnapshot,
  type TournamentRuleset,
  type TournamentState,
} from './sim/TournamentSim.ts';
import { createTrack } from './sim/TrackMath.ts';
import { CharacterSelect } from './ui/CharacterSelect.ts';
import { DebugHud } from './ui/DebugHud.ts';
import { HowToPlayModal } from './ui/HowToPlayModal.ts';
import { LobbyUI } from './ui/LobbyUI.ts';
import { PauseMenu } from './ui/PauseMenu.ts';
import { RaceHud } from './ui/RaceHud.ts';
import { ScreenManager, type GameScreen } from './ui/ScreenManager.ts';
import { SettingsModal } from './ui/SettingsModal.ts';
import { TitleScreen } from './ui/TitleScreen.ts';
import { TournamentSetup } from './ui/TournamentSetup.ts';

const appRoot = document.querySelector<HTMLDivElement>('#app');
if (!appRoot) {
  throw new Error('Missing #app mount element');
}

const settingsStore = new SettingsStore();
const initialSettings = settingsStore.get();

let track = createTrack('sunset_circuit');
const raceState = createRaceState(track, 0, ALL_CHARACTERS);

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
for (const profile of RACER_ROSTER) {
  const view = createPlaceholderKart(profile.colorHex);
  view.group.name = `kart-${profile.name.toLowerCase()}`;
  sceneManager.scene.add(view.group);
  kartViews.set(profile.id, view);

  const assetKey = getKartAssetKey(profile.id);
  void kartLoader.loadOne(assetKey).then((loaded) => {
    if (!loaded) return;
    const nodes = kartLoader.cloneKartModel(assetKey);
    if (nodes) {
      view.attachModel(nodes);
    }
  });
}

function syncActiveKartViewVisibility(): void {
  for (const view of kartViews.values()) {
    view.group.visible = false;
  }
  for (const r of raceState.racers) {
    const view = kartViews.get(r.profile.id);
    if (view) {
      view.group.visible = true;
    }
  }
}
syncActiveKartViewVisibility();

const audioEngine = new AudioEngine({
  muted: initialSettings.muted,
  volume: initialSettings.masterVolume,
  engineVolume: initialSettings.engineVolume,
  sfxVolume: initialSettings.sfxVolume,
});
const inputSampler = new InputSampler();
const chaseCamera = new ChaseCamera(sceneManager.camera);
chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
const menuCamera = new MenuCamera(sceneManager.camera);

const roomManager = new RoomManager();
const netSync = new NetSync();

let simAccumulator = 0;
let activeRaceSeq = -1;
let worldSnapSeq = 0;
let hitEventSeq = 0;
let skillReqSeq = 0;
let lobbyClaimSeq = 0;
let blinkNetSeq = 0;
let guestSkillWasPressed = false;
let matchStartedInOnline = false;
let chaosState: ChaosShowcaseState | null = null;
let chaosVisitCount = 0;
let showcaseSlot = 0;
let selectedSoloCharacter: CharacterId = 'apex';
let activeTournament: TournamentState | null = null;
let championshipFanfarePlayed = false;
let onlineMatchMode: MatchMode = 'single';
let onlineTournamentRuleset: TournamentRuleset = 'skills';
let isOnlineRoundLoading = false;
let roundLoadingTimerId = 0;
let loadingRoundIndex = -1;
let loadingRaceSeq = -1;
const pendingRoundReadyUsers = new Set<string>();
let activeHostUserId: string | null = null;
let syncingAudioSettings = false;
let lastKnownMuted = initialSettings.muted;

interface TimedNetBlink extends WireBlink {
  ttl: number;
}
const recentHostBlinks: TimedNetBlink[] = [];
const seenGuestBlinkIds = new Set<number>();

// Audio/particle edge-trigger trackers for the local player
let prevCountdownCeil = -1;
let prevRacePhase = '';
let prevPlayerLap = 1;
let prevPlayerFinished = false;
let finishFanfarePlayed = false;
let prevSkillStartLocked = true;
let skillUnlockCuePlayed = false;
let prevDriftTier: DriftTier = 0;
let prevBoosting = false;
let prevWrongWayRespawns = 0;
let particleEmitAccum = 0;
const prevRacerDriftTiers: DriftTier[] = [0, 0, 0, 0, 0];
const prevRacerBoostTiers: BoostColorTier[] = ['none', 'none', 'none', 'none', 'none'];

const urlRoomId = new URLSearchParams(window.location.search).get('room') ?? '';

function resetAudioTrackers(): void {
  prevCountdownCeil = -1;
  prevRacePhase = '';
  prevPlayerLap = 1;
  prevPlayerFinished = false;
  finishFanfarePlayed = false;
  prevSkillStartLocked = true;
  skillUnlockCuePlayed = false;
  prevDriftTier = 0;
  prevBoosting = false;
  prevWrongWayRespawns = 0;
  prevRacerDriftTiers.fill(0);
  prevRacerBoostTiers.fill('none');
  particlePool.clear();
}

function switchActiveTrack(nextTrackId: TrackId): void {
  if (track.id === nextTrackId) return;
  sceneManager.scene.remove(builtTrack.group);
  builtTrack.dispose();

  track = createTrack(nextTrackId);
  builtTrack = buildTrackScene(track, propLoader);
  builtTrack.setEnergyPadsVisible(raceState.skillsEnabled);
  sceneManager.scene.add(builtTrack.group);
  sceneManager.applyEnvironmentTheme(track.id);
  raceHud.setTrack(track);

  skillViews.clearTransientVfx();
  resetRace(raceState, undefined, track);
  syncActiveKartViewVisibility();
  chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
  Object.assign(window, { track });
}

function enterChaosAttractMode(): void {
  activeTournament = null;
  championshipFanfarePlayed = false;
  switchActiveTrack('sunset_circuit');
  chaosVisitCount += 1;
  skillViews.clearTransientVfx();
  chaosState = createChaosShowcaseState(raceState, 1337 + chaosVisitCount * 37, ALL_CHARACTERS);
  raceState.skillsEnabled = true;
  builtTrack.setEnergyPadsVisible(true);
  syncActiveKartViewVisibility();
  resetAudioTrackers();
  simAccumulator = 0;
  const target = getChaosCameraTarget(chaosState);
  menuCamera.reset(target.packCenter, target.packForward);
  skillViews.sync(raceState.skillWorld, 0);
}

function enterGridShowcase(slotOrChar: number | CharacterId, explicitLineup?: LineupTuple): void {
  chaosState = null;
  skillViews.clearTransientVfx();
  if (typeof slotOrChar === 'string') {
    const lineup = explicitLineup ?? buildSoloLineup(slotOrChar);
    const slot = Math.max(0, lineup.indexOf(slotOrChar));
    showcaseSlot = slot;
    resetRace(raceState, slot, track, lineup);
  } else {
    const lineup = explicitLineup ?? DEFAULT_LINEUP;
    showcaseSlot = Math.max(0, Math.min(lineup.length - 1, slotOrChar));
    resetRace(raceState, showcaseSlot, track, lineup);
  }
  builtTrack.setEnergyPadsVisible(true);
  syncActiveKartViewVisibility();
  resetAudioTrackers();
  simAccumulator = 0;
  skillViews.sync(raceState.skillWorld, 0);
}

function launchCurrentTournamentRound(): void {
  if (!activeTournament) return;
  chaosState = null;
  skillViews.clearTransientVfx();
  const roundSpec = getCurrentTournamentTrack(activeTournament);
  switchActiveTrack(roundSpec.trackId);
  const gridOrder = getNextRoundGridOrder(activeTournament);
  const playerSlot = Math.max(0, gridOrder.indexOf(activeTournament.playerCharacter));
  const skillsOn = activeTournament.ruleset === 'skills';
  resetRace(raceState, playerSlot, track, gridOrder, {
    skillsEnabled: skillsOn,
    gridOrder,
  });
  builtTrack.setEnergyPadsVisible(skillsOn);
  syncActiveKartViewVisibility();
  netSync.reset();
  raceHud.reset();
  resetAudioTrackers();
  championshipFanfarePlayed = false;
  raceHud.setNetworkStatus('offline', 1, true);
  pauseMenu.setNetRole('offline', true);
  chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
  simAccumulator = 0;
  screenManager.resetTo('RACING');
}

function startNewChampionship(
  playerChar: CharacterId,
  ruleset: TournamentRuleset,
): void {
  selectedSoloCharacter = playerChar;
  activeTournament = createTournamentState(playerChar, ruleset);
  launchCurrentTournamentRound();
}

function clearOnlineRoundLoading(): void {
  window.clearTimeout(roundLoadingTimerId);
  roundLoadingTimerId = 0;
  pendingRoundReadyUsers.clear();
  isOnlineRoundLoading = false;
  loadingRoundIndex = -1;
  loadingRaceSeq = -1;
  raceHud.setRoundLoading(false);
}

function handleTournamentNextRoundAction(): void {
  const netRole = roomManager.getRole();
  if (netRole === 'host') {
    void handleHostOnlineNextRoundAction();
    return;
  }
  if (!activeTournament) return;
  if (!activeTournament.roundRecorded) {
    recordRoundResult(activeTournament, raceState);
  }
  if (advanceToNextRound(activeTournament)) {
    audioEngine.playUiConfirm();
    launchCurrentTournamentRound();
  } else {
    audioEngine.playUiConfirm();
    if (!championshipFanfarePlayed) {
      championshipFanfarePlayed = true;
      const champRank = activeTournament.standings.findIndex((s) => s.isPlayer) + 1;
      audioEngine.playChampionshipFanfare(champRank === 1);
    }
    raceHud.update(raceState, 0, activeTournament);
  }
}

function openTournamentSetupScreen(): void {
  activeTournament = null;
  championshipFanfarePlayed = false;
  switchActiveTrack('sunset_circuit');
  enterGridShowcase(tournamentSetup.getSelectedCharacter());
  netSync.reset();
  raceHud.reset();
  screenManager.resetTo('TITLE');
  screenManager.push('TOURNAMENT_SETUP');
}

const raceHud = new RaceHud(
  appRoot,
  track,
  () => {
    const role = roomManager.getRole();
    if (role === 'offline') {
      if (activeTournament) {
        launchCurrentTournamentRound();
      } else {
        restartSoloRace();
      }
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
  () => {
    exitSoloToTitle();
  },
  () => {
    handleTournamentNextRoundAction();
  },
  () => {
    if (roomManager.getRole() === 'host') {
      void returnHostToLobby('tournament');
    } else {
      openTournamentSetupScreen();
    }
  },
);

const racingScreen: GameScreen = {
  id: 'RACING',
  onEnter: () => {
    raceHud.setHudVisible(true);
  },
  onResume: () => {
    raceHud.setHudVisible(true);
  },
  onExit: () => {
    raceHud.setHudVisible(false);
    audioEngine.silenceContinuous();
  },
};

const resultsScreen: GameScreen = {
  id: 'RESULTS',
  onEnter: () => {
    raceHud.setHudVisible(true);
  },
  onExit: () => {
    // RaceHud hides results overlay automatically when race resets
  },
  handleNavAction: (action) => raceHud.handleResultsNavAction(action),
};

const screenManager = new ScreenManager((top) => {
  const showHud = screenManager.has('RACING');
  raceHud.setHudVisible(showHud);

  const isChaosScreen =
    top === 'TITLE' ||
    top === 'HOW_TO_PLAY' ||
    (top === 'SETTINGS' && !screenManager.has('RACING'));

  if (isChaosScreen && !chaosState) {
    enterChaosAttractMode();
  } else if (
    (top === 'SOLO_SETUP' || top === 'TOURNAMENT_SETUP' || top === 'ONLINE_LOBBY') &&
    chaosState
  ) {
    if (top === 'SOLO_SETUP') {
      enterGridShowcase(charSelect.getSelectedCharacter());
    } else if (top === 'TOURNAMENT_SETUP') {
      enterGridShowcase(tournamentSetup.getSelectedCharacter());
    } else {
      enterGridShowcase(showcaseSlot);
    }
  }
});

const titleScreen = new TitleScreen(appRoot, audioEngine, {
  onPlayGame: () => {
    activeTournament = null;
    enterGridShowcase(charSelect.getSelectedCharacter());
    screenManager.push('SOLO_SETUP');
  },
  onChampionship: () => {
    activeTournament = null;
    switchActiveTrack('sunset_circuit');
    enterGridShowcase(tournamentSetup.getSelectedCharacter());
    screenManager.push('TOURNAMENT_SETUP');
  },
  onMultiplayer: () => {
    activeTournament = null;
    enterGridShowcase(0, DEFAULT_LINEUP);
    lobbyUI.showMenu();
    screenManager.push('ONLINE_LOBBY');
  },
  onHowToPlay: () => {
    screenManager.push('HOW_TO_PLAY');
  },
  onSettings: () => {
    screenManager.push('SETTINGS');
  },
});

const tournamentSetup = new TournamentSetup(
  appRoot,
  selectedSoloCharacter,
  audioEngine,
  {
    onSelectCharacter: (characterId) => {
      selectedSoloCharacter = characterId;
      enterGridShowcase(characterId);
    },
    onStartChampionship: (characterId, ruleset) => {
      startNewChampionship(characterId, ruleset);
    },
    onBack: () => {
      screenManager.pop();
    },
  },
);

const howToPlayModal = new HowToPlayModal(appRoot, audioEngine, () => {
  screenManager.pop();
});

const settingsModal = new SettingsModal(appRoot, settingsStore, audioEngine, () => {
  screenManager.pop();
});

const pauseMenu = new PauseMenu(appRoot, audioEngine, {
  onResume: () => {
    screenManager.pop();
  },
  onRestartSolo: () => {
    restartSoloRace();
  },
  onOpenSettings: () => {
    screenManager.push('SETTINGS');
  },
  onChangeSetupSolo: () => {
    openSoloCharSelect();
  },
  onExitToTitle: () => {
    exitSoloToTitle();
  },
  onLeaveOnlineRoom: () => {
    void leaveOnlineToMenu();
  },
});

const charSelect = new CharacterSelect(
  appRoot,
  selectedSoloCharacter,
  track.id,
  audioEngine,
  {
    onSelectTrack: (previewTrackId) => {
      switchActiveTrack(previewTrackId);
    },
    onSelectCharacter: (characterId) => {
      selectedSoloCharacter = characterId;
      enterGridShowcase(characterId);
    },
    onStart: (selectedChar, selectedTrackId) => {
      selectedSoloCharacter = selectedChar;
      switchActiveTrack(selectedTrackId);
      restartSoloRace(selectedChar);
    },
    onBack: () => {
      screenManager.pop();
    },
  },
);

const lobbyUI = new LobbyUI(
  appRoot,
  urlRoomId,
  audioEngine,
  settingsStore,
  {
    onBackToTitle: () => {
      screenManager.pop();
    },
    onCreateRoom: async (playerName) => {
      const code = generateShortRoomCode();
      const startChar = selectedSoloCharacter;
      onlineMatchMode = 'single';
      onlineTournamentRuleset = 'skills';
      activeTournament = null;
      clearOnlineRoundLoading();
      const self = await roomManager.createHostRoom(code, playerName, 0, startChar);
      activeHostUserId = self.userId;
      showcaseSlot = 0;
      lobbyUI.showRoom('host', self.roomId, roomManager.getInviteUrl());
      reconcileHostLobbyMatch();
    },
    onJoinRoom: async (roomId, playerName) => {
      const guestChar: CharacterId = selectedSoloCharacter === 'apex' ? 'nova' : selectedSoloCharacter;
      activeTournament = null;
      activeHostUserId = null;
      clearOnlineRoundLoading();
      const self = await roomManager.joinGuestRoom(roomId, playerName, 1, guestChar);
      if (roomManager.getRole() !== 'guest') return;
      const currentMatch = roomManager.getMatchState();
      if (!canAcceptUserInMatch(currentMatch, self.userId)) {
        await rejectLateJoinToLobby('Championship already in progress — cannot join mid-season.');
        return;
      }
      showcaseSlot = 1;
      lobbyUI.showRoom('guest', self.roomId, roomManager.getInviteUrl());
      lobbyUI.renderRoomLobby(
        currentMatch,
        roomManager.getPlayers(),
        self.userId,
        'guest',
      );
    },
    onSelectMatchMode: (mode) => {
      if (roomManager.getRole() !== 'host') return;
      onlineMatchMode = mode;
      if (mode === 'tournament' && track.id !== 'sunset_circuit') {
        switchActiveTrack('sunset_circuit');
      }
      reconcileHostLobbyMatch();
    },
    onSelectTournamentRuleset: (ruleset) => {
      if (roomManager.getRole() !== 'host') return;
      onlineTournamentRuleset = ruleset;
      reconcileHostLobbyMatch();
    },
    onSelectTrack: (trackId) => {
      if (roomManager.getRole() !== 'host') return;
      switchActiveTrack(trackId);
      reconcileHostLobbyMatch();
    },
    onSelectCharacter: (characterId) => {
      void updateLocalLobbyCharacter(characterId);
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
  },
);

screenManager.register(titleScreen);
screenManager.register(howToPlayModal);
screenManager.register(settingsModal);
screenManager.register(pauseMenu);
screenManager.register(charSelect);
screenManager.register(tournamentSetup);
screenManager.register(lobbyUI);
screenManager.register(racingScreen);
screenManager.register(resultsScreen);

screenManager.setPauseHandler(() => {
  if (raceState.phase === 'finished') return;
  pauseMenu.setNetRole(roomManager.getRole(), activeTournament !== null);
  audioEngine.playUiToggle();
  if (roomManager.getRole() === 'offline') {
    audioEngine.silenceContinuous();
  }
  screenManager.push('PAUSE');
});

const debugHud = new DebugHud(appRoot);

// Live-wire SettingsStore -> Audio, Camera, Renderer, HUD
settingsStore.subscribe((s) => {
  syncingAudioSettings = true;
  audioEngine.applySettings({
    muted: s.muted,
    volume: s.masterVolume,
    engineVolume: s.engineVolume,
    sfxVolume: s.sfxVolume,
  });
  syncingAudioSettings = false;

  appRoot.classList.toggle('reduced-motion', s.reducedMotion);
  chaseCamera.setReducedMotion(s.reducedMotion);
  chaseCamera.setShakeStrength(s.cameraShake);
  menuCamera.setReducedMotion(s.reducedMotion);
  menuCamera.setShakeStrength(s.cameraShake);
  raceHud.setReducedMotion(s.reducedMotion);
  sceneManager.setResolutionScale(s.resolutionScale);
  sceneManager.setShadowsEnabled(s.shadowsEnabled);
});

audioEngine.subscribe((a) => {
  if (a.muted !== lastKnownMuted) {
    lastKnownMuted = a.muted;
    raceHud.showMuteToast(a.muted);
  }
  if (!syncingAudioSettings) {
    settingsStore.update({
      muted: a.muted,
      masterVolume: a.volume,
    });
  }
});

function countHumansInMatch(match: MatchState | null): number {
  if (!match) return 1;
  return match.slots.filter((s) => !s.isBot).length;
}

function extractLineupFromMatch(match: MatchState | null): LineupTuple {
  if (!match) return DEFAULT_LINEUP;
  if (match.lineup && match.lineup.length === MAX_RACERS) {
    return normalizeLineup(match.lineup, DEFAULT_LINEUP, MAX_RACERS);
  }
  const fromSlots = match.slots.map(
    (s) => s.characterId ?? characterIdFromRacerId(s.racerId),
  );
  return normalizeLineup(fromSlots, DEFAULT_LINEUP, MAX_RACERS);
}

function reconcileHostLobbyMatch(claimOverride?: LobbyClaimOverride): void {
  if (roomManager.getRole() !== 'host') return;
  const current = roomManager.getMatchState();
  const players = roomManager.getPlayers();
  const self = roomManager.getSelfInfo();
  if (!self) return;

  if (current && current.phase !== 'lobby') {
    lobbyUI.renderRoomLobby(current, players, self.userId, 'host');
    return;
  }

  const { seats, slots, lineup } = reconcileHostLobbySeats({
    players,
    hostUserId: self.userId,
    prevSeats: current?.seats,
    prevSlots: current?.slots,
    claimOverride,
  });
  const hostSlot = Math.max(
    0,
    seats.findIndex((s) => s.userId === self.userId),
  );
  if (screenManager.current() === 'ONLINE_LOBBY') {
    enterGridShowcase(hostSlot, lineup);
  }
  const nextMatch: MatchState = {
    phase: 'lobby',
    matchMode: onlineMatchMode,
    tournamentRuleset: onlineTournamentRuleset,
    hostUserId: self.userId,
    trackId: onlineMatchMode === 'tournament' ? 'sunset_circuit' : track.id,
    lineup,
    gridOrderSlots: [0, 1, 2, 3],
    countdownTimer: 3.0,
    goBannerTimer: 0,
    raceElapsed: 0,
    finishCountdown: null,
    lobbyVersion: (current?.lobbyVersion ?? 0) + 1,
    raceSeq: current?.raceSeq ?? 0,
    roundLoading: false,
    loadingRoundIndex: 0,
    tournament: null,
    seats,
    slots,
    standings: current?.standings ?? [],
  };
  void roomManager.setMatchState(nextMatch);
  lobbyUI.renderRoomLobby(nextMatch, players, self.userId, 'host');
}

async function updateLocalLobbyCharacter(desiredChar: CharacterId): Promise<void> {
  const self = roomManager.getSelfInfo();
  if (!self) return;
  const players = roomManager.getPlayers();
  const match = roomManager.getMatchState();
  const takenByOther = match?.seats
    ? match.seats.some(
      (s) =>
        s.connected &&
        s.userId &&
        s.userId !== self.userId &&
        s.characterId === desiredChar,
    )
    : match?.slots.some(
      (s) =>
        !s.isBot &&
        s.userId &&
        s.userId !== self.userId &&
        (s.characterId ?? characterIdFromRacerId(s.racerId)) === desiredChar,
    );
  if (takenByOther) return;

  const current = players[self.userId] ?? {
    userId: self.userId,
    name: lobbyUI.getPlayerName(),
    slot: 0,
    characterId: desiredChar,
    ready: true,
  };

  if (roomManager.getRole() === 'host') {
    reconcileHostLobbyMatch({
      userId: self.userId,
      characterId: desiredChar,
      name: current.name,
    });
  } else {
    roomManager.sendLobbyClaim({
      characterId: desiredChar,
      name: current.name,
      seq: ++lobbyClaimSeq,
    });
  }

  await roomManager.setLocalPlayerProfile({
    ...current,
    characterId: desiredChar,
  });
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

async function finishHostRoundLoading(
  expectedRaceSeq: number,
  expectedRoundIndex: number,
): Promise<void> {
  if (
    !isOnlineRoundLoading ||
    roomManager.getRole() !== 'host' ||
    activeRaceSeq !== expectedRaceSeq ||
    loadingRoundIndex !== expectedRoundIndex
  ) {
    return;
  }
  clearOnlineRoundLoading();
  raceState.countdownTimer = COUNTDOWN_DURATION;
  raceState.phase = 'countdown';
  const current = roomManager.getMatchState();
  if (!current) return;
  await roomManager.setMatchState({
    ...current,
    phase: 'countdown',
    countdownTimer: COUNTDOWN_DURATION,
    roundLoading: false,
  });
}

async function launchOnlineChampionshipRoundFromHost(
  seats: MatchState['seats'],
  slots: MatchState['slots'],
  lineup: LineupTuple,
  hostSlot: number,
): Promise<void> {
  const self = roomManager.getSelfInfo();
  if (!self || roomManager.getRole() !== 'host' || !activeTournament || !seats) return;

  const current = roomManager.getMatchState();
  const roundSpec = getCurrentTournamentTrack(activeTournament);
  const gridOrderSlots =
    activeTournament.currentRoundIndex === 0
      ? [0, 1, 2, 3]
      : getNextRoundGridSlotOrder(activeTournament);
  const skillsOn = activeTournament.ruleset === 'skills';

  chaosState = null;
  skillViews.clearTransientVfx();
  recentHostBlinks.length = 0;
  clearOnlineRoundLoading();

  switchActiveTrack(roundSpec.trackId);
  resetRace(raceState, hostSlot, track, lineup, {
    skillsEnabled: skillsOn,
    gridOrderSlots,
  });
  builtTrack.setEnergyPadsVisible(skillsOn);
  syncActiveKartViewVisibility();
  configureOnlineSlots(
    raceState,
    slots.map((s) => ({
      slot: s.slot,
      characterId: s.characterId,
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
  championshipFanfarePlayed = false;
  raceHud.setNetworkStatus('host', slots.filter((s) => !s.isBot).length, true);
  chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
  simAccumulator = 0;
  matchStartedInOnline = true;
  pauseMenu.setNetRole('host', true);
  screenManager.resetTo('RACING');

  const connectedUsers = new Set(roomManager.getConnectedUserIds());
  pendingRoundReadyUsers.clear();
  for (const s of slots) {
    if (!s.isBot && s.userId && s.userId !== self.userId && connectedUsers.has(s.userId)) {
      pendingRoundReadyUsers.add(s.userId);
    }
  }

  const nextRaceSeq = (current?.raceSeq ?? 0) + 1;
  activeRaceSeq = nextRaceSeq;
  isOnlineRoundLoading = pendingRoundReadyUsers.size > 0;
  if (isOnlineRoundLoading) {
    loadingRoundIndex = roundSpec.roundIndex;
    loadingRaceSeq = nextRaceSeq;
    const trackName = TRACKS_BY_ID[roundSpec.trackId]?.name ?? roundSpec.gpName;
    raceHud.setRoundLoading(true, roundSpec.roundNumber, trackName);
    roundLoadingTimerId = window.setTimeout(() => {
      void finishHostRoundLoading(nextRaceSeq, roundSpec.roundIndex);
    }, 6000);
  } else {
    raceHud.setRoundLoading(false);
  }

  const nextMatch: MatchState = {
    phase: 'countdown',
    matchMode: 'tournament',
    tournamentRuleset: activeTournament.ruleset,
    hostUserId: self.userId,
    trackId: roundSpec.trackId,
    lineup,
    gridOrderSlots,
    countdownTimer: raceState.countdownTimer,
    goBannerTimer: 0,
    raceElapsed: 0,
    finishCountdown: null,
    lobbyVersion: current?.lobbyVersion ?? 1,
    raceSeq: nextRaceSeq,
    roundLoading: isOnlineRoundLoading,
    loadingRoundIndex: roundSpec.roundIndex,
    tournament: serializeTournamentSnapshot(activeTournament),
    seats,
    slots,
    standings: raceState.racers.map((r, idx) => ({
      slot: idx,
      racerId: r.profile.id,
      rank: r.rank,
      completedLaps: r.completedLaps,
      currentLap: r.currentLap,
      finished: r.finished,
      finishTime: r.finishTime,
      dnf: r.dnf,
    })),
  };
  await roomManager.setMatchState(nextMatch);
}

async function handleHostOnlineNextRoundAction(): Promise<void> {
  const self = roomManager.getSelfInfo();
  if (!self || roomManager.getRole() !== 'host' || !activeTournament) return;
  const current = roomManager.getMatchState();
  if (!current || raceState.phase !== 'finished') return;

  if (!activeTournament.roundRecorded) {
    recordRoundResult(activeTournament, raceState);
  }
  if (!advanceToNextRound(activeTournament)) {
    return;
  }

  audioEngine.playUiConfirm();
  const seats = current.seats ?? [];
  const slots = current.slots;
  const lineup = extractLineupFromMatch(current);
  const hostSlot = Math.max(
    0,
    slots.findIndex((s) => s.userId === self.userId),
  );
  await launchOnlineChampionshipRoundFromHost(seats, slots, lineup, hostSlot);
}

async function startOnlineRaceFromHost(): Promise<void> {
  const self = roomManager.getSelfInfo();
  if (!self || roomManager.getRole() !== 'host') return;
  const current = roomManager.getMatchState();
  const { seats, slots, lineup } = reconcileHostLobbySeats({
    players: roomManager.getPlayers(),
    hostUserId: self.userId,
    prevSeats: current?.seats,
    prevSlots: current?.slots,
  });
  const hostSlot = Math.max(
    0,
    seats.findIndex((s) => s.userId === self.userId),
  );

  if (onlineMatchMode === 'tournament') {
    const roster = buildTournamentRosterFromSeats(seats, self.userId);
    const hostChar = seats[hostSlot]?.characterId ?? lineup[hostSlot] ?? 'apex';
    activeTournament = createTournamentState(
      hostChar,
      onlineTournamentRuleset,
      roster,
      true,
    );
    await launchOnlineChampionshipRoundFromHost(seats, slots, lineup, hostSlot);
    return;
  }

  activeTournament = null;
  championshipFanfarePlayed = false;
  clearOnlineRoundLoading();
  chaosState = null;
  skillViews.clearTransientVfx();
  recentHostBlinks.length = 0;
  resetRace(raceState, hostSlot, track, lineup, {
    skillsEnabled: true,
    gridOrderSlots: [0, 1, 2, 3],
  });
  builtTrack.setEnergyPadsVisible(true);
  syncActiveKartViewVisibility();
  configureOnlineSlots(
    raceState,
    slots.map((s) => ({
      slot: s.slot,
      characterId: s.characterId,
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
  raceHud.setNetworkStatus('host', slots.filter((s) => !s.isBot).length, false);
  chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
  simAccumulator = 0;
  matchStartedInOnline = true;
  pauseMenu.setNetRole('host', false);
  screenManager.resetTo('RACING');

  const nextMatch: MatchState = {
    phase: 'countdown',
    matchMode: 'single',
    tournamentRuleset: onlineTournamentRuleset,
    hostUserId: self.userId,
    trackId: track.id,
    lineup,
    gridOrderSlots: [0, 1, 2, 3],
    countdownTimer: raceState.countdownTimer,
    goBannerTimer: 0,
    raceElapsed: 0,
    finishCountdown: null,
    lobbyVersion: current?.lobbyVersion ?? 1,
    raceSeq: (current?.raceSeq ?? 0) + 1,
    roundLoading: false,
    loadingRoundIndex: 0,
    tournament: null,
    seats,
    slots,
    standings: raceState.racers.map((r, idx) => ({
      slot: idx,
      racerId: r.profile.id,
      rank: r.rank,
      completedLaps: r.completedLaps,
      currentLap: r.currentLap,
      finished: r.finished,
      finishTime: r.finishTime,
      dnf: r.dnf,
    })),
  };
  activeRaceSeq = nextMatch.raceSeq;
  await roomManager.setMatchState(nextMatch);
}

async function returnHostToLobby(nextModeOverride?: MatchMode): Promise<void> {
  const self = roomManager.getSelfInfo();
  if (!self || roomManager.getRole() !== 'host') return;
  const current = roomManager.getMatchState();
  if (nextModeOverride) {
    onlineMatchMode = nextModeOverride;
  }
  activeTournament = null;
  championshipFanfarePlayed = false;
  clearOnlineRoundLoading();
  matchStartedInOnline = false;
  recentHostBlinks.length = 0;
  resetAudioTrackers();
  const { seats, slots, lineup } = reconcileHostLobbySeats({
    players: roomManager.getPlayers(),
    hostUserId: self.userId,
    prevSeats: current?.seats,
    prevSlots: current?.slots,
  });
  const hostSlot = Math.max(
    0,
    seats.findIndex((s) => s.userId === self.userId),
  );
  if (onlineMatchMode === 'tournament' && track.id !== 'sunset_circuit') {
    switchActiveTrack('sunset_circuit');
  }
  enterGridShowcase(hostSlot, lineup);
  const nextMatch: MatchState = {
    phase: 'lobby',
    matchMode: onlineMatchMode,
    tournamentRuleset: onlineTournamentRuleset,
    hostUserId: self.userId,
    trackId: onlineMatchMode === 'tournament' ? 'sunset_circuit' : track.id,
    lineup,
    gridOrderSlots: [0, 1, 2, 3],
    countdownTimer: 3.0,
    goBannerTimer: 0,
    raceElapsed: 0,
    finishCountdown: null,
    lobbyVersion: (current?.lobbyVersion ?? 0) + 1,
    raceSeq: current?.raceSeq ?? 0,
    roundLoading: false,
    loadingRoundIndex: 0,
    tournament: null,
    seats,
    slots,
    standings: [],
  };
  await roomManager.setMatchState(nextMatch);
  screenManager.resetTo('TITLE');
  screenManager.push('ONLINE_LOBBY');
  lobbyUI.showRoom('host', self.roomId, roomManager.getInviteUrl());
  lobbyUI.renderRoomLobby(nextMatch, roomManager.getPlayers(), self.userId, 'host');
}

async function leaveOnlineToMenu(titleNoticeMsg?: string): Promise<void> {
  matchStartedInOnline = false;
  activeRaceSeq = -1;
  activeTournament = null;
  championshipFanfarePlayed = false;
  activeHostUserId = null;
  clearOnlineRoundLoading();
  recentHostBlinks.length = 0;
  seenGuestBlinkIds.clear();
  skillViews.clearTransientVfx();
  netSync.reset();
  await roomManager.leave();
  resetRace(raceState, 0, track, buildSoloLineup(selectedSoloCharacter), {
    skillsEnabled: true,
  });
  builtTrack.setEnergyPadsVisible(true);
  syncActiveKartViewVisibility();
  raceHud.reset();
  resetAudioTrackers();
  raceHud.setNetworkStatus('offline', 1, false);
  pauseMenu.setNetRole('offline', false);
  screenManager.resetTo('TITLE');
  if (titleNoticeMsg) {
    titleScreen.showNotice(titleNoticeMsg);
  }
}

async function rejectLateJoinToLobby(reasonMsg: string): Promise<void> {
  matchStartedInOnline = false;
  activeRaceSeq = -1;
  activeTournament = null;
  championshipFanfarePlayed = false;
  activeHostUserId = null;
  clearOnlineRoundLoading();
  netSync.reset();
  await roomManager.leave();
  resetRace(raceState, 0, track, buildSoloLineup(selectedSoloCharacter), {
    skillsEnabled: true,
  });
  builtTrack.setEnergyPadsVisible(true);
  syncActiveKartViewVisibility();
  raceHud.reset();
  resetAudioTrackers();
  screenManager.resetTo('TITLE');
  lobbyUI.showMenu();
  screenManager.push('ONLINE_LOBBY');
  lobbyUI.showError(reasonMsg);
}

function applyMatchStateOnGuest(match: MatchState): void {
  const self = roomManager.getSelfInfo();
  if (!self) return;

  activeHostUserId =
    match.hostUserId ??
    match.seats?.find((s) => s.isHost)?.userId ??
    activeHostUserId;

  if (!canAcceptUserInMatch(match, self.userId)) {
    void rejectLateJoinToLobby('Championship already in progress — cannot join mid-season.');
    return;
  }

  onlineMatchMode = match.matchMode ?? 'single';
  onlineTournamentRuleset = match.tournamentRuleset ?? 'skills';

  if (match.trackId && match.trackId !== track.id) {
    switchActiveTrack(match.trackId);
  }

  const lineup = extractLineupFromMatch(match);

  if (match.phase === 'lobby') {
    activeTournament = null;
    championshipFanfarePlayed = false;
    clearOnlineRoundLoading();
    const guestSlot = Math.max(
      0,
      match.slots.findIndex((s) => s.userId === self.userId),
    );
    if (matchStartedInOnline) {
      matchStartedInOnline = false;
      resetAudioTrackers();
      enterGridShowcase(guestSlot, lineup);
      screenManager.resetTo('TITLE');
      screenManager.push('ONLINE_LOBBY');
      lobbyUI.showRoom('guest', self.roomId, roomManager.getInviteUrl());
    } else if (screenManager.current() === 'ONLINE_LOBBY') {
      enterGridShowcase(guestSlot, lineup);
    }
    lobbyUI.renderRoomLobby(match, roomManager.getPlayers(), self.userId, 'guest');
    return;
  }

  const isTourney = match.matchMode === 'tournament';
  const skillsOn = isTourney ? match.tournamentRuleset !== 'no_skills' : true;

  if (match.raceSeq !== activeRaceSeq) {
    activeRaceSeq = match.raceSeq;
    matchStartedInOnline = true;
    chaosState = null;
    seenGuestBlinkIds.clear();
    skillViews.clearTransientVfx();
    const guestSlot = Math.max(
      0,
      match.slots.findIndex((s) => s.userId === self.userId),
    );
    resetRace(raceState, guestSlot, track, lineup, {
      skillsEnabled: skillsOn,
      gridOrderSlots: match.gridOrderSlots,
    });
    builtTrack.setEnergyPadsVisible(skillsOn);
    syncActiveKartViewVisibility();
    configureOnlineSlots(
      raceState,
      match.slots.map((s) => ({
        slot: s.slot,
        characterId: s.characterId,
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
    championshipFanfarePlayed = false;
    raceHud.setNetworkStatus('guest', countHumansInMatch(match), isTourney);
    chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
    simAccumulator = 0;
    guestSkillWasPressed = false;
    pauseMenu.setNetRole('guest', isTourney);
    screenManager.resetTo('RACING');

    if (isTourney) {
      roomManager.sendRoundReady({
        roundIndex: match.loadingRoundIndex ?? match.tournament?.roundIndex ?? 0,
        raceSeq: match.raceSeq,
      });
    }
  }

  isOnlineRoundLoading = Boolean(match.roundLoading);
  if (isOnlineRoundLoading) {
    const roundIdx = match.loadingRoundIndex ?? match.tournament?.roundIndex ?? 0;
    const roundNum = roundIdx + 1;
    const trackName = TRACKS_BY_ID[match.trackId]?.name ?? '';
    raceHud.setRoundLoading(true, roundNum, trackName);
  } else {
    raceHud.setRoundLoading(false);
  }

  if (isTourney && match.tournament) {
    activeTournament = applyTournamentSnapshot(
      match.tournament,
      getPlayerEntry(raceState).profile.characterId,
      true,
    );
    if (isTournamentComplete(activeTournament) && !championshipFanfarePlayed) {
      championshipFanfarePlayed = true;
      const champRank = activeTournament.standings.findIndex((s) => s.isPlayer) + 1;
      audioEngine.playChampionshipFanfare(champRank === 1);
    }
  } else if (!isTourney) {
    activeTournament = null;
  }

  for (const s of match.slots) {
    const racer = raceState.racers[s.slot];
    if (!racer) continue;
    racer.isBot = s.isBot;
    racer.displayName = s.displayName;
  }

  raceState.skillsEnabled = skillsOn;
  raceState.phase = match.phase;
  raceState.countdownTimer = match.countdownTimer;
  raceState.goBannerTimer = match.goBannerTimer;
  raceState.raceElapsed = match.raceElapsed;
  raceState.finishCountdown = match.finishCountdown ?? null;
  if (match.phase === 'finished' && match.standings.length > 0) {
    for (const st of match.standings) {
      const racer = raceState.racers[st.slot];
      if (!racer) continue;
      racer.rank = st.rank;
      racer.completedLaps = st.completedLaps;
      racer.currentLap = st.currentLap;
      racer.finished = st.finished;
      racer.finishTime = st.finishTime;
      racer.dnf = Boolean(st.dnf);
    }
  }
  raceHud.setNetworkStatus('guest', countHumansInMatch(match), isTourney);
}

function applyWorldSnapOnGuest(snap: WorldSnapMsg): void {
  if (isOnlineRoundLoading) return;
  const rxMs = performance.now();
  for (const botPose of snap.bots) {
    if (botPose.slot !== raceState.playerSlot) {
      netSync.pushRemotePose(botPose, rxMs);
    }
  }

  raceState.phase = snap.phase === 'lobby' ? 'countdown' : snap.phase;
  raceState.countdownTimer = snap.countdownTimer;
  raceState.goBannerTimer = snap.goBannerTimer;
  if (
    raceState.phase !== 'racing' ||
    Math.abs(raceState.raceElapsed - snap.raceElapsed) > 0.25
  ) {
    raceState.raceElapsed = snap.raceElapsed;
  }
  raceState.finishCountdown = snap.finishCountdown ?? null;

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
    racer.dnf = Boolean(st.dnf);
  }

  if (snap.blinks) {
    for (const b of snap.blinks) {
      if (seenGuestBlinkIds.has(b.id)) continue;
      seenGuestBlinkIds.add(b.id);
      const fromPos = { x: b.x0, y: b.y0, z: b.z0 };
      const toPos = { x: b.x1, y: b.y1, z: b.z1 };
      skillViews.addBlinkStreak(fromPos, toPos, b.colorHex);
      particlePool.spawnBurst(b.x0, b.y0 + 0.5, b.z0, b.colorHex, 14, 10);
      particlePool.spawnBurst(b.x1, b.y1 + 0.5, b.z1, 0xfef08a, 16, 11);
    }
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

function spawnPhaseBlinkVfx(ev: SkillEvent): void {
  const fromPos = {
    x: ev.originX ?? ev.position.x,
    y: ev.originY ?? ev.position.y,
    z: ev.originZ ?? ev.position.z,
  };
  skillViews.addBlinkStreak(fromPos, ev.position, 0xf59e0b);
  particlePool.spawnBurst(fromPos.x, fromPos.y + 0.55, fromPos.z, 0xf59e0b, 14, 10);
  particlePool.spawnBurst(ev.position.x, ev.position.y + 0.55, ev.position.z, 0xfef08a, 18, 12);
}

function handleChaosParticles(events: readonly SkillEvent[]): void {
  for (const ev of events) {
    if (ev.type === 'orb_hit') {
      particlePool.spawnBurst(ev.position.x, ev.position.y, ev.position.z, 0x00f5ff, 14, 10);
      menuCamera.addTrauma(0.28);
    } else if (ev.type === 'mine_hit') {
      particlePool.spawnBurst(ev.position.x, ev.position.y, ev.position.z, 0xc084fc, 14, 10);
      menuCamera.addTrauma(0.32);
    } else if (ev.type === 'shield_block' || ev.type === 'shield_activate') {
      particlePool.spawnBurst(ev.position.x, ev.position.y, ev.position.z, 0x10b981, 12, 9);
      if ((ev.hitCount ?? 0) > 0) {
        menuCamera.addTrauma(0.24);
      }
    } else if (ev.type === 'phase_blink') {
      spawnPhaseBlinkVfx(ev);
      menuCamera.addTrauma(0.22);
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
    } else if (ev.type === 'phase_blink') {
      spawnPhaseBlinkVfx(ev);
    } else if (ev.type === 'energy_pad' && ev.racerId === raceState.playerId) {
      particlePool.spawnBurst(ev.position.x, ev.position.y, ev.position.z, 0xa855f7, 10, 8);
    }

    if (involvesPlayer) {
      audioEngine.playSkillSfx(ev.type);
    }

    if (ev.type === 'dash' && ev.racerId === raceState.playerId) {
      chaseCamera.addTrauma(0.32);
    } else if (ev.type === 'phase_blink' && ev.racerId === raceState.playerId) {
      chaseCamera.addTrauma(0.28);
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

    if (ev.type === 'phase_blink') {
      recentHostBlinks.push({
        id: ++blinkNetSeq,
        x0: Number((ev.originX ?? ev.position.x).toFixed(2)),
        y0: Number((ev.originY ?? ev.position.y).toFixed(2)),
        z0: Number((ev.originZ ?? ev.position.z).toFixed(2)),
        x1: Number(ev.position.x.toFixed(2)),
        y1: Number(ev.position.y.toFixed(2)),
        z1: Number(ev.position.z.toFixed(2)),
        colorHex: 0xf59e0b,
        ttl: 0.45,
      });
      const caster = raceState.racers.find((r) => r.profile.id === ev.racerId);
      if (caster && caster.isRemoteHuman && caster.remoteUserId) {
        roomManager.sendHitEvent(
          {
            seq: ++hitEventSeq,
            kind: 'blink_approved',
            targetSlot: raceState.racers.indexOf(caster),
            sourceId: ev.racerId,
            spinoutDuration: 0,
            impulseX: 0,
            impulseZ: 0,
            hopVel: 0,
            speedFactor: 1,
            hitCount: 0,
            cooldownSeconds: caster.kart.skillCooldown,
            warpX: caster.kart.pose.position.x,
            warpY: caster.kart.pose.position.y,
            warpZ: caster.kart.pose.position.z,
            warpYaw: caster.kart.pose.yaw,
            originX: ev.originX,
            originY: ev.originY,
            originZ: ev.originZ,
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
  onLobbyClaim: (msg: LobbyClaimMsg, userId: string) => {
    if (roomManager.getRole() !== 'host') return;
    const current = roomManager.getMatchState();
    if (current && current.phase !== 'lobby') return;
    reconcileHostLobbyMatch({
      userId,
      characterId: msg.characterId,
      name: msg.name,
    });
  },
  onRoundReady: (msg: RoundReadyMsg, userId: string) => {
    if (roomManager.getRole() !== 'host' || !isOnlineRoundLoading) return;
    if (msg.raceSeq !== loadingRaceSeq || msg.roundIndex !== loadingRoundIndex) return;
    pendingRoundReadyUsers.delete(userId);
    if (pendingRoundReadyUsers.size === 0) {
      void finishHostRoundLoading(msg.raceSeq, msg.roundIndex);
    }
  },
  onUserJoin: () => {
    if (roomManager.getRole() !== 'host') return;
    const current = roomManager.getMatchState();
    const lockedSeason =
      current &&
      current.matchMode === 'tournament' &&
      (current.phase !== 'lobby' || Boolean(current.roundLoading) || Boolean(current.tournament));
    if (lockedSeason) {
      void roomManager.setMatchState(current);
      return;
    }
    if (!current || current.phase === 'lobby') {
      reconcileHostLobbyMatch();
    } else {
      void roomManager.setMatchState(current);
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
    if (!raceState.skillsEnabled || isOnlineRoundLoading) return;
    const racer = raceState.racers[msg.slot];
    if (!racer || racer.remoteUserId !== userId) return;
    if (raceState.phase !== 'racing' || getSkillStartLockRemaining(raceState) > 0) return;
    tryActivateSkill(raceState.skillWorld, racer, raceState.racers, track, {
      phase: raceState.phase,
      raceElapsed: raceState.raceElapsed,
      skillsEnabled: raceState.skillsEnabled,
    });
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
    applyHitEventToKart(localPlayer.kart, hit, track);

    if (hit.kind === 'dash_approved') {
      raceHud.pushAlert('TURBO DASH!', 'good', 1.4);
      chaseCamera.addTrauma(0.32);
      audioEngine.playSkillSfx('dash');
      particlePool.spawnBurst(localPlayer.kart.pose.position.x, localPlayer.kart.pose.position.y, localPlayer.kart.pose.position.z, 0xff453a, 12, 9);
    } else if (hit.kind === 'blink_approved') {
      raceHud.pushAlert('PHASE BLINK!', 'good', 1.2);
      chaseCamera.addTrauma(0.28);
      audioEngine.playSkillSfx('phase_blink');
      const origin = {
        x: hit.originX ?? localPlayer.kart.pose.position.x,
        y: hit.originY ?? localPlayer.kart.pose.position.y,
        z: hit.originZ ?? localPlayer.kart.pose.position.z,
      };
      skillViews.addBlinkStreak(origin, localPlayer.kart.pose.position, 0xf59e0b);
      particlePool.spawnBurst(origin.x, origin.y + 0.55, origin.z, 0xf59e0b, 14, 10);
      particlePool.spawnBurst(localPlayer.kart.pose.position.x, localPlayer.kart.pose.position.y + 0.55, localPlayer.kart.pose.position.z, 0xfef08a, 18, 12);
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
    const role = roomManager.getRole();
    if (role === 'guest') {
      if (activeHostUserId && userId === activeHostUserId) {
        const msg =
          activeTournament || onlineMatchMode === 'tournament'
            ? 'Host disconnected — championship ended'
            : 'Host disconnected — room closed';
        void leaveOnlineToMenu(msg);
      }
      return;
    }
    if (role !== 'host') return;
    const current = roomManager.getMatchState();
    if (!current) return;

    if (current.phase === 'lobby') {
      reconcileHostLobbyMatch();
      return;
    }

    const slotsCopy = current.slots.map((s) => ({ ...s }));
    const seatsCopy = current.seats ? current.seats.map((s) => ({ ...s })) : undefined;
    const freedSlot = reassignDisconnectedSlotToBot(
      slotsCopy,
      userId,
      raceState.racers.map((r) => r.profile.name),
    );
    if (freedSlot !== -1) {
      handOffSlotToBot(raceState, freedSlot);
      netSync.clearSlot(freedSlot);
      if (seatsCopy && seatsCopy[freedSlot]) {
        seatsCopy[freedSlot] = {
          ...seatsCopy[freedSlot],
          userId: null,
          name: slotsCopy[freedSlot].displayName,
          isHost: false,
          connected: false,
        };
      }
      if (activeTournament) {
        const freedRacerId =
          slotsCopy[freedSlot].characterId ??
          characterIdFromRacerId(slotsCopy[freedSlot].racerId);
        markTournamentSeatDisconnected(
          activeTournament,
          freedRacerId,
          slotsCopy[freedSlot].displayName,
        );
      }

      if (isOnlineRoundLoading && pendingRoundReadyUsers.has(userId)) {
        pendingRoundReadyUsers.delete(userId);
        if (pendingRoundReadyUsers.size === 0) {
          window.clearTimeout(roundLoadingTimerId);
          roundLoadingTimerId = 0;
          isOnlineRoundLoading = false;
          loadingRoundIndex = -1;
          loadingRaceSeq = -1;
          raceHud.setRoundLoading(false);
          raceState.countdownTimer = COUNTDOWN_DURATION;
          raceState.phase = 'countdown';
        }
      }

      const updated: MatchState = {
        ...current,
        seats: seatsCopy,
        slots: slotsCopy,
        roundLoading: isOnlineRoundLoading,
        countdownTimer: raceState.countdownTimer,
        phase: raceState.phase,
        tournament: activeTournament
          ? serializeTournamentSnapshot(activeTournament)
          : current.tournament,
      };
      void roomManager.setMatchState(updated);
      raceHud.setNetworkStatus('host', countHumansInMatch(updated), activeTournament !== null);
      const freedName = raceState.racers[freedSlot]?.profile.name ?? 'Racer';
      raceHud.pushAlert(
        `${freedName} left — AI Bot took over`,
        'info',
        2.2,
      );
    }
  },
  onError: (err) => {
    if (err.code === 'room-full') {
      lobbyUI.showError('Room is full (max 4 players).');
      void leaveOnlineToMenu();
      return;
    }
    if (err.code === 'peer-connect-failed') {
      const missingTurn = !err.turnConfigured || !roomManager.hasTurnConfigured();
      const note = missingTurn
        ? 'A friend had trouble connecting over strict NAT/firewall (no TURN relay configured). Other peers can still race, or retry joining.'
        : 'A friend had trouble establishing a direct P2P link. They can retry joining — Host can still start the race.';
      lobbyUI.showError(note, true);
      return;
    }
    lobbyUI.showError(`Network error (${err.code}): ${err.message}`);
  },
});

function restartSoloRace(nextChar?: CharacterId): void {
  chaosState = null;
  activeTournament = null;
  championshipFanfarePlayed = false;
  skillViews.clearTransientVfx();
  const charId = nextChar ?? selectedSoloCharacter;
  selectedSoloCharacter = charId;
  const lineup = buildSoloLineup(charId);
  resetRace(raceState, 0, track, lineup, { skillsEnabled: true });
  builtTrack.setEnergyPadsVisible(true);
  syncActiveKartViewVisibility();
  netSync.reset();
  raceHud.reset();
  resetAudioTrackers();
  raceHud.setNetworkStatus('offline', 1, false);
  pauseMenu.setNetRole('offline', false);
  chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
  simAccumulator = 0;
  screenManager.resetTo('RACING');
}

function openSoloCharSelect(): void {
  activeTournament = null;
  championshipFanfarePlayed = false;
  enterGridShowcase(charSelect.getSelectedCharacter());
  netSync.reset();
  raceHud.reset();
  screenManager.resetTo('TITLE');
  screenManager.push('SOLO_SETUP');
}

function exitSoloToTitle(): void {
  activeTournament = null;
  championshipFanfarePlayed = false;
  raceState.skillsEnabled = true;
  builtTrack.setEnergyPadsVisible(true);
  netSync.reset();
  raceHud.reset();
  pauseMenu.setNetRole('offline', false);
  screenManager.resetTo('TITLE');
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

    if (track.id === 'temple_canopy' && Math.abs(k.speed) > 8 && pos.y < 1.35) {
      for (const side of [-1, 1] as const) {
        const rx = pos.x + right.x * side * 0.74 - fwd.x * 0.92;
        const ry = pos.y + 0.12;
        const rz = pos.z + right.z * side * 0.74 - fwd.z * 0.92;
        // Crisp translucent water spray mist plume
        particlePool.spawn(
          rx + (Math.random() - 0.5) * 0.14,
          ry + 0.04,
          rz + (Math.random() - 0.5) * 0.14,
          -fwd.x * 4.6 + right.x * side * (1.8 + Math.random() * 1.3),
          1.4 + Math.random() * 1.4,
          -fwd.z * 4.6 + right.z * side * (1.8 + Math.random() * 1.3),
          0xe0f2fe,
          0.34,
          0.05,
          0.22,
          -7.5,
        );
        // Fine aqua water droplets arcing behind rear tires
        particlePool.spawn(
          rx + (Math.random() - 0.5) * 0.14,
          ry,
          rz + (Math.random() - 0.5) * 0.14,
          -fwd.x * 5.2 + right.x * side * (1.4 + Math.random() * 1.5),
          2.0 + Math.random() * 1.6,
          -fwd.z * 5.2 + right.z * side * (1.4 + Math.random() * 1.5),
          0x22d3ee,
          0.26,
          0.04,
          0.24,
          -12.5,
        );
      }
    } else if (
      (track.id === 'canyon_mirage' || track.id === 'temple_canopy') &&
      k.isOffRoad &&
      Math.abs(k.speed) > 8
    ) {
      const dustHex = track.id === 'temple_canopy' ? 0x5c4a32 : 0xd9a66c;
      for (const side of [-1, 1] as const) {
        const dx = pos.x + right.x * side * 0.72 - fwd.x * 0.82;
        const dy = pos.y + 0.16;
        const dz = pos.z + right.z * side * 0.72 - fwd.z * 0.82;
        particlePool.spawn(
          dx + (Math.random() - 0.5) * 0.25,
          dy,
          dz + (Math.random() - 0.5) * 0.25,
          -fwd.x * 3.5 + (Math.random() - 0.5) * 2.2,
          1.2 + Math.random() * 1.6,
          -fwd.z * 3.5 + (Math.random() - 0.5) * 2.2,
          dustHex,
          1.15,
          1.75,
          0.34,
          -2.5,
        );
      }
    } else if (track.id === 'neo_tokyo_drift' && Math.abs(k.speed) > 24 && Math.random() < 0.65) {
      for (const side of [-1, 1] as const) {
        const mx = pos.x + right.x * side * 0.72 - fwd.x * 0.9;
        const my = pos.y + 0.11;
        const mz = pos.z + right.z * side * 0.72 - fwd.z * 0.9;
        particlePool.spawn(
          mx + (Math.random() - 0.5) * 0.14,
          my,
          mz + (Math.random() - 0.5) * 0.14,
          -fwd.x * 5.8 + right.x * side * (0.9 + Math.random() * 0.8),
          0.65 + Math.random() * 0.75,
          -fwd.z * 5.8 + right.z * side * (0.9 + Math.random() * 0.8),
          side < 0 ? 0x7dd3fc : 0x94a3b8,
          0.26,
          0.05,
          0.18,
          -3.6,
        );
      }
    }
  }
}

// Start on Opening Screen (or auto-jump into Online Lobby if ?room=... is present)
screenManager.resetTo('TITLE');
if (urlRoomId) {
  lobbyUI.showMenu();
  screenManager.push('ONLINE_LOBBY');
}

Object.assign(window, {
  raceState,
  track,
  roomManager,
  netSync,
  audioEngine,
  particlePool,
  screenManager,
  settingsStore,
  vehicleTuning: DEFAULT_VEHICLE_TUNING,
});

sceneManager.start((dt, elapsed) => {
  screenManager.pollGamepad(dt);

  const topScreen = screenManager.current();
  const netRole = roomManager.getRole();
  const inRaceStack = screenManager.has('RACING');
  const isChaosMode =
    !inRaceStack &&
    (topScreen === 'TITLE' || topScreen === 'HOW_TO_PLAY' || topScreen === 'SETTINGS');
  const isShowcaseMode =
    !inRaceStack && (topScreen === 'SOLO_SETUP' || topScreen === 'ONLINE_LOBBY');
  const isSoloPaused = inRaceStack && topScreen !== 'RACING' && topScreen !== 'RESULTS' && netRole === 'offline';

  let input = { throttle: 0, brake: 0, steer: 0, drift: false, skill: false };
  const nowMs = performance.now();

  if (isChaosMode && chaosState) {
    // 1. Live 4-Kart Chaos Attract Mode on Sunset Circuit
    inputSampler.consumeResetPressed();
    simAccumulator = Math.min(simAccumulator + dt, SIM_FIXED_DT * MAX_SIM_SUBSTEPS);
    while (simAccumulator >= SIM_FIXED_DT) {
      const events = stepChaosShowcase(chaosState, raceState, SIM_FIXED_DT);
      handleChaosParticles(events);
      simAccumulator -= SIM_FIXED_DT;
    }

    checkRacerVfxTransitions();
    particleEmitAccum += dt;
    if (particleEmitAccum >= 0.033) {
      particleEmitAccum = 0;
      emitKartParticles();
    }

    audioEngine.updateContinuous({
      active: false,
      speed: 0,
      isDrifting: false,
      isBoosting: false,
      isOffRoad: false,
    });

    const alpha = simAccumulator / SIM_FIXED_DT;
    for (const racer of raceState.racers) {
      const view = kartViews.get(racer.profile.id);
      if (!view) continue;
      view.sync(interpolateKartPose(racer.kart, alpha), racer.kart, elapsed);
    }

    const camTarget = getChaosCameraTarget(chaosState);
    sceneManager.setShadowTarget(
      camTarget.packCenter.x,
      camTarget.packCenter.y,
      camTarget.packCenter.z,
    );
    menuCamera.updateChaos(camTarget, dt);
    particlePool.update(dt);
    builtTrack.update(elapsed, sceneManager.camera.position);
    skillViews.sync(raceState.skillWorld, elapsed);
    raceHud.updateToast(dt);
    debugHud.update({
      dt,
      renderer: sceneManager.renderer,
      race: raceState,
      input,
      netStats: roomManager.getRateStats(nowMs),
    });
    return;
  }

  if (isShowcaseMode) {
    // 2. Grid Showcase Mode (Solo Setup / Online Lobby)
    inputSampler.consumeResetPressed();
    audioEngine.updateContinuous({
      active: false,
      speed: 0,
      isDrifting: false,
      isBoosting: false,
      isOffRoad: false,
    });

    for (const racer of raceState.racers) {
      const view = kartViews.get(racer.profile.id);
      if (!view) continue;
      view.sync(racer.kart.pose, racer.kart, elapsed);
    }

    const targetRacer = raceState.racers[showcaseSlot] ?? raceState.racers[0];
    sceneManager.setShadowTarget(
      targetRacer.kart.pose.position.x,
      targetRacer.kart.pose.position.y,
      targetRacer.kart.pose.position.z,
    );
    menuCamera.updateShowcase(targetRacer.kart.pose, dt);
    particlePool.update(dt);
    builtTrack.update(elapsed, sceneManager.camera.position);
    skillViews.sync(raceState.skillWorld, elapsed);
    raceHud.updateToast(dt);
    debugHud.update({
      dt,
      renderer: sceneManager.renderer,
      race: raceState,
      input,
      netStats: roomManager.getRateStats(nowMs),
    });
    return;
  }

  // 3. Active Race / Pause / Results Mode
  const isWaitingRoundLoad = netRole !== 'offline' && isOnlineRoundLoading;
  const allowDrivingInput = topScreen === 'RACING' && !isWaitingRoundLoad;
  if (
    !isWaitingRoundLoad &&
    (allowDrivingInput || (topScreen === 'RESULTS' && netRole === 'offline' && !activeTournament)) &&
    inputSampler.consumeResetPressed()
  ) {
    if (netRole === 'offline') {
      if (activeTournament) {
        launchCurrentTournamentRound();
      } else {
        restartSoloRace();
      }
    } else if (netRole === 'host' && !activeTournament) {
      void startOnlineRaceFromHost();
    }
  } else if (!allowDrivingInput) {
    inputSampler.consumeResetPressed();
  }

  input = allowDrivingInput
    ? inputSampler.sample()
    : { throttle: 0, brake: 0, steer: 0, drift: false, skill: false };

  if (!isSoloPaused && !isWaitingRoundLoad) {
    if (netRole === 'guest') {
      const skillPressed = input.skill && !guestSkillWasPressed;
      guestSkillWasPressed = input.skill;
      if (
        raceState.skillsEnabled &&
        skillPressed &&
        raceState.phase === 'racing' &&
        getSkillStartLockRemaining(raceState) <= 0
      ) {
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

    if (
      netRole !== 'guest' &&
      activeTournament &&
      !activeTournament.roundRecorded &&
      raceState.phase === 'finished'
    ) {
      recordRoundResult(activeTournament, raceState);
      if (isTournamentComplete(activeTournament) && !championshipFanfarePlayed) {
        championshipFanfarePlayed = true;
        const champRank = activeTournament.standings.findIndex((s) => s.isPlayer) + 1;
        audioEngine.playChampionshipFanfare(champRank === 1);
      }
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
              finishCountdown: raceState.finishCountdown,
              tournament:
                activeTournament
                  ? serializeTournamentSnapshot(activeTournament)
                  : curMatch.tournament,
              standings:
                raceState.phase === 'finished'
                  ? raceState.racers.map((r, idx) => ({
                    slot: idx,
                    racerId: r.profile.id,
                    rank: r.rank,
                    completedLaps: r.completedLaps,
                    currentLap: r.currentLap,
                    finished: r.finished,
                    finishTime: r.finishTime,
                    dnf: r.dnf,
                  }))
                  : curMatch.standings,
            });
          }
        }
      }
    }

    const player = getPlayerEntry(raceState);

    if ((player.finished || raceState.phase === 'finished') && topScreen !== 'RESULTS') {
      if (topScreen === 'PAUSE' || topScreen === 'SETTINGS') {
        screenManager.resetTo('RACING');
      }
      screenManager.push('RESULTS');
    }

    if (raceState.phase === 'countdown') {
      const ceil = Math.max(1, Math.ceil(raceState.countdownTimer));
      if (ceil !== prevCountdownCeil) {
        prevCountdownCeil = ceil;
        audioEngine.playCountdownBeep(false);
      }
    } else if (raceState.phase === 'racing' && prevRacePhase === 'countdown') {
      audioEngine.playCountdownBeep(true);
    }

    const skillStartLockedNow = getSkillStartLockRemaining(raceState) > 0;
    if (
      raceState.skillsEnabled &&
      !skillUnlockCuePlayed &&
      prevSkillStartLocked &&
      !skillStartLockedNow &&
      raceState.phase === 'racing'
    ) {
      skillUnlockCuePlayed = true;
      audioEngine.playUiToggle();
    }
    prevSkillStartLocked = skillStartLockedNow;

    if (
      !finishFanfarePlayed &&
      ((player.finished && !prevPlayerFinished) ||
        (raceState.phase === 'finished' && prevRacePhase !== 'finished'))
    ) {
      finishFanfarePlayed = true;
      if (!(activeTournament && isTournamentComplete(activeTournament))) {
        audioEngine.playFinishFanfare(player.rank === 1 && !player.dnf);
      }
    }
    prevPlayerFinished = player.finished;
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
      active:
        topScreen === 'RACING' &&
        (raceState.phase === 'countdown' || raceState.phase === 'racing'),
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

    for (let i = recentHostBlinks.length - 1; i >= 0; i--) {
      recentHostBlinks[i].ttl -= dt;
      if (recentHostBlinks[i].ttl <= 0) {
        recentHostBlinks.splice(i, 1);
      }
    }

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
          finishCountdown:
            raceState.finishCountdown !== null
              ? Number(raceState.finishCountdown.toFixed(2))
              : null,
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
          blinks: recentHostBlinks.map((b) => ({
            id: b.id,
            x0: b.x0,
            y0: b.y0,
            z0: b.z0,
            x1: b.x1,
            y1: b.y1,
            z1: b.z1,
            colorHex: b.colorHex,
          })),
          standings: raceState.racers.map((r, idx) => ({
            slot: idx,
            racerId: r.profile.id,
            rank: r.rank,
            completedLaps: r.completedLaps,
            currentLap: r.currentLap,
            finished: r.finished,
            finishTime: r.finishTime !== null ? Number(r.finishTime.toFixed(3)) : null,
            dnf: r.dnf,
          })),
          cooldowns: raceState.racers.map((r) => Number(r.kart.skillCooldown.toFixed(2))),
        };
        roomManager.sendWorldSnap(snap);
      }
    }
  } else {
    audioEngine.silenceContinuous();
  }

  if (!isSoloPaused) {
    particlePool.update(dt);
    builtTrack.update(elapsed, sceneManager.camera.position);
  }

  const alpha = isSoloPaused ? 0 : simAccumulator / SIM_FIXED_DT;
  for (let idx = 0; idx < raceState.racers.length; idx++) {
    const racer = raceState.racers[idx];
    const view = kartViews.get(racer.profile.id);
    if (!view) continue;

    let pose: KartPose;
    if (racer.isRemoteHuman) {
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
  skillViews.sync(raceState.skillWorld, elapsed);

  const player = getPlayerEntry(raceState);
  const playerRenderPose = interpolateKartPose(player.kart, alpha);

  sceneManager.setShadowTarget(
    playerRenderPose.position.x,
    playerRenderPose.position.y,
    playerRenderPose.position.z,
  );
  if (!isSoloPaused) {
    chaseCamera.update(
      playerRenderPose,
      player.kart.speed,
      player.kart.boostTimer > 0 || player.kart.dashTimer > 0,
      dt,
    );
  }

  raceHud.update(raceState, isSoloPaused ? 0 : dt, activeTournament);
  debugHud.update({
    dt,
    renderer: sceneManager.renderer,
    race: raceState,
    input,
    netStats: roomManager.getRateStats(nowMs),
  });
});

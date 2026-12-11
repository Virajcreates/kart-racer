import './style.css';
import { Vector3 } from 'three';
import { AudioEngine } from './audio/AudioEngine.ts';
import {
  ALL_CHARACTERS,
  buildSoloLineup,
  DEFAULT_LINEUP,
  RACER_ROSTER,
  type CharacterId,
  type LineupTuple,
} from './config/raceConfig.ts';
import { SettingsStore } from './config/settings.ts';
import {
  getSkillStartLockRemaining,
  RACE_START_SKILL_LOCK_SECONDS,
  SKILL_BY_RACER_ID,
} from './config/skills.ts';
import type { TrackId } from './config/tracks.ts';
import {
  DEFAULT_VEHICLE_TUNING,
  MAX_SIM_SUBSTEPS,
  SIM_FIXED_DT,
} from './config/vehicleTuning.ts';
import { InputSampler } from './input/InputSampler.ts';
import {
  gameplayStart,
  gameplayStop,
  initPoki,
  isPokiAdPlaying,
  isTouchCapableDevice,
  notifyLoadingFinished,
  runCommercialBreak,
} from './platform/poki.ts';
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
} from './sim/KartSim.ts';
import {
  consumeSkillEvents,
  createRaceState,
  getPlayerEntry,
  resetRace,
  stepRace,
} from './sim/RaceSim.ts';
import type { SkillEvent } from './sim/SkillSystem.ts';
import {
  advanceToNextRound,
  createTournamentState,
  getCurrentTournamentTrack,
  getNextRoundGridOrder,
  isTournamentComplete,
  recordRoundResult,
  type TournamentRuleset,
  type TournamentState,
} from './sim/TournamentSim.ts';
import { createTrack } from './sim/TrackMath.ts';
import { CharacterSelect } from './ui/CharacterSelect.ts';
import { DebugHud } from './ui/DebugHud.ts';
import { HowToPlayModal } from './ui/HowToPlayModal.ts';
import { getSkillIconSvg } from './ui/icons.ts';
import { PauseMenu } from './ui/PauseMenu.ts';
import { RaceHud } from './ui/RaceHud.ts';
import { RotateOverlay } from './ui/RotateOverlay.ts';
import { ScreenManager, type GameScreen } from './ui/ScreenManager.ts';
import { SettingsModal } from './ui/SettingsModal.ts';
import { TitleScreen } from './ui/TitleScreen.ts';
import { TouchControls } from './ui/TouchControls.ts';
import { TournamentSetup } from './ui/TournamentSetup.ts';

const appRoot = document.querySelector<HTMLDivElement>('#app');
if (!appRoot) {
  throw new Error('Missing #app mount element');
}

const settingsStore = new SettingsStore();
const initialSettings = settingsStore.get();

let touchModeActive = isTouchCapableDevice();
appRoot.classList.toggle('is-touch-device', touchModeActive);

let track = createTrack('sunset_circuit');
const raceState = createRaceState(track, 0, ALL_CHARACTERS);

const propLoader = new PropLoader();
const propPreloadPromise = propLoader.preloadAll();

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
const kartPreloadPromises: Promise<void>[] = [];
for (const profile of RACER_ROSTER) {
  const view = createPlaceholderKart(profile.colorHex);
  view.group.name = `kart-${profile.name.toLowerCase()}`;
  sceneManager.scene.add(view.group);
  kartViews.set(profile.id, view);

  const assetKey = getKartAssetKey(profile.id);
  const p = kartLoader.loadOne(assetKey).then((loaded) => {
    if (!loaded) return;
    const nodes = kartLoader.cloneKartModel(assetKey);
    if (nodes) {
      view.attachModel(nodes);
    }
  });
  kartPreloadPromises.push(p);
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

let simAccumulator = 0;
let chaosState: ChaosShowcaseState | null = null;
let chaosVisitCount = 0;
let selectedSoloCharacter: CharacterId = 'apex';
let activeTournament: TournamentState | null = null;
let championshipFanfarePlayed = false;
let hasStartedAnyRace = false;
let syncingAudioSettings = false;
let lastKnownMuted = initialSettings.muted;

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

const OFFLINE_NET_STATS = {
  role: 'offline' as const,
  peerCount: 0,
  txPerSec: 0,
  rxPerSec: 0,
};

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
  sceneManager.scene.add(builtTrack.group);
  sceneManager.applyEnvironmentTheme(track.id);
  raceHud.setTrack(track);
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
    resetRace(raceState, slot, track, lineup);
  } else {
    const lineup = explicitLineup ?? DEFAULT_LINEUP;
    const slot = Math.max(0, Math.min(lineup.length - 1, slotOrChar));
    resetRace(raceState, slot, track, lineup);
  }
  builtTrack.setEnergyPadsVisible(true);
  syncActiveKartViewVisibility();
  resetAudioTrackers();
  simAccumulator = 0;
  skillViews.sync(raceState.skillWorld, 0);
}

function launchCurrentTournamentRound(): void {
  if (!activeTournament) return;
  hasStartedAnyRace = true;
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

async function triggerCommercialBreakSafe(): Promise<void> {
  inputSampler.consumeResetPressed();
  touchControls.clearAll();
  audioEngine.silenceContinuous();
  await runCommercialBreak(
    () => {
      audioEngine.setExternalSuspend('ad', true);
    },
    () => {
      audioEngine.setExternalSuspend('ad', false);
    },
  );
}

async function launchSoloRaceWithGate(
  selectedChar: CharacterId,
  selectedTrackId: TrackId,
): Promise<void> {
  if (isPokiAdPlaying() || rotateLocked) return;
  if (hasStartedAnyRace) {
    await triggerCommercialBreakSafe();
  }
  selectedSoloCharacter = selectedChar;
  switchActiveTrack(selectedTrackId);
  restartSoloRace(selectedChar);
}

async function launchChampionshipWithGate(
  playerChar: CharacterId,
  ruleset: TournamentRuleset,
): Promise<void> {
  if (isPokiAdPlaying() || rotateLocked) return;
  if (hasStartedAnyRace) {
    await triggerCommercialBreakSafe();
  }
  startNewChampionship(playerChar, ruleset);
}

async function replayCurrentRaceWithBreak(): Promise<void> {
  if (isPokiAdPlaying()) return;
  gameplayStop();
  await triggerCommercialBreakSafe();
  if (activeTournament) {
    launchCurrentTournamentRound();
  } else {
    restartSoloRace();
  }
}

async function resumeFromPauseWithBreak(): Promise<void> {
  if (isPokiAdPlaying()) return;
  if (screenManager.current() !== 'PAUSE') return;
  await triggerCommercialBreakSafe();
  if (screenManager.current() === 'PAUSE') {
    screenManager.pop();
  }
}

async function handleTournamentNextRoundAction(): Promise<void> {
  if (!activeTournament || isPokiAdPlaying()) return;
  if (!activeTournament.roundRecorded) {
    recordRoundResult(activeTournament, raceState);
  }
  if (advanceToNextRound(activeTournament)) {
    gameplayStop();
    await triggerCommercialBreakSafe();
    audioEngine.playUiConfirm();
    launchCurrentTournamentRound();
  } else {
    gameplayStop();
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
  gameplayStop();
  activeTournament = null;
  championshipFanfarePlayed = false;
  switchActiveTrack('sunset_circuit');
  enterGridShowcase(tournamentSetup.getSelectedCharacter());
  raceHud.reset();
  screenManager.resetTo('TITLE');
  screenManager.push('TOURNAMENT_SETUP');
}

const raceHud = new RaceHud(
  appRoot,
  track,
  () => {
    void replayCurrentRaceWithBreak();
  },
  () => {
    openSoloCharSelect();
  },
  () => {
    exitSoloToTitle();
  },
  () => {
    void handleTournamentNextRoundAction();
  },
  () => {
    openTournamentSetupScreen();
  },
);
raceHud.setTouchMode(touchModeActive);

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
    gameplayStop();
    raceHud.setHudVisible(true);
  },
  onExit: () => {
    // RaceHud hides results overlay automatically when race resets
  },
  handleNavAction: (action) => {
    if (isPokiAdPlaying()) return true;
    return raceHud.handleResultsNavAction(action);
  },
};

let rotateLocked = false;
let landscapeLockAttempted = false;

const screenManager = new ScreenManager((top) => {
  const showHud = screenManager.has('RACING');
  raceHud.setHudVisible(showHud);

  if (top === 'RACING' && !rotateLocked && !isPokiAdPlaying()) {
    gameplayStart();
  } else {
    gameplayStop();
  }

  const isChaosScreen =
    top === 'TITLE' ||
    top === 'HOW_TO_PLAY' ||
    (top === 'SETTINGS' && !screenManager.has('RACING'));

  if (isChaosScreen && !chaosState) {
    enterChaosAttractMode();
  } else if (
    (top === 'SOLO_SETUP' || top === 'TOURNAMENT_SETUP') &&
    chaosState
  ) {
    if (top === 'SOLO_SETUP') {
      enterGridShowcase(charSelect.getSelectedCharacter());
    } else {
      enterGridShowcase(tournamentSetup.getSelectedCharacter());
    }
  }
});

function requestPauseFromInput(): void {
  if (isPokiAdPlaying() || rotateLocked) return;
  if (screenManager.current() !== 'RACING') return;
  if (raceState.phase === 'finished') return;
  gameplayStop();
  touchControls.clearAll();
  pauseMenu.setNetRole('offline', activeTournament !== null);
  audioEngine.playUiToggle();
  audioEngine.silenceContinuous();
  screenManager.push('PAUSE');
}

const touchControls = new TouchControls(appRoot, () => {
  requestPauseFromInput();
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
      tryLockLandscapeOrientation();
      void launchChampionshipWithGate(characterId, ruleset);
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
    void resumeFromPauseWithBreak();
  },
  onRestartSolo: () => {
    void replayCurrentRaceWithBreak();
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
    exitSoloToTitle();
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
      tryLockLandscapeOrientation();
      void launchSoloRaceWithGate(selectedChar, selectedTrackId);
    },
    onBack: () => {
      screenManager.pop();
    },
  },
);

screenManager.register(titleScreen);
screenManager.register(howToPlayModal);
screenManager.register(settingsModal);
screenManager.register(pauseMenu);
screenManager.register(charSelect);
screenManager.register(tournamentSetup);
screenManager.register(racingScreen);
screenManager.register(resultsScreen);

screenManager.setPauseHandler(() => {
  requestPauseFromInput();
});
screenManager.setInputBlockedCheck(() => isPokiAdPlaying() || rotateLocked);

const debugHud = new DebugHud(appRoot);
const rotateOverlay = new RotateOverlay(appRoot);

function tryLockLandscapeOrientation(): void {
  if (landscapeLockAttempted || !touchModeActive) return;
  landscapeLockAttempted = true;
  try {
    const orient = screen?.orientation as { lock?: (o: string) => Promise<void> } | undefined;
    if (orient && typeof orient.lock === 'function') {
      void orient.lock('landscape').catch(() => {});
    }
  } catch {
    // Ignore on browsers where orientation.lock is unsupported (e.g. iOS Safari)
  }
}

function syncRotateLockState(): void {
  const isTouch = isTouchCapableDevice() || touchModeActive;
  const shouldLock = isTouch && window.innerHeight > window.innerWidth;
  if (shouldLock === rotateLocked) return;
  rotateLocked = shouldLock;
  rotateOverlay.setVisible(rotateLocked);
  audioEngine.setExternalSuspend('rotate', rotateLocked);
  if (rotateLocked) {
    touchControls.clearAll();
    if (screenManager.current() === 'RACING' && raceState.phase !== 'finished') {
      gameplayStop();
    }
  } else if (
    screenManager.current() === 'RACING' &&
    raceState.phase !== 'finished' &&
    !isPokiAdPlaying()
  ) {
    gameplayStart();
  }
}
syncRotateLockState();
window.addEventListener('resize', syncRotateLockState);
window.addEventListener('orientationchange', syncRotateLockState);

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

// Prevent parent Poki iframe scroll on Arrow keys, Space, or Wheel
window.addEventListener(
  'keydown',
  (e: KeyboardEvent) => {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement
    ) {
      return;
    }
    if (
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight' ||
      e.code === 'Space'
    ) {
      e.preventDefault();
    }
  },
  { passive: false },
);

window.addEventListener(
  'wheel',
  (e: WheelEvent) => {
    e.preventDefault();
  },
  { passive: false },
);

// Auto-activate Touch Controls if a real touch tap occurs (hybrid/tablet support)
window.addEventListener(
  'pointerdown',
  (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      if (!touchModeActive) {
        touchModeActive = true;
        appRoot.classList.add('is-touch-device');
        raceHud.setTouchMode(true);
        syncRotateLockState();
      }
      tryLockLandscapeOrientation();
    }
  },
  { passive: true },
);

// Mute/suspend audio when tab hides & safely pause active racing
document.addEventListener('visibilitychange', () => {
  audioEngine.setExternalSuspend('hidden', document.hidden);
  if (document.hidden) {
    touchControls.clearAll();
    if (screenManager.current() === 'RACING' && raceState.phase !== 'finished') {
      requestPauseFromInput();
    }
  }
});

window.addEventListener('blur', () => {
  touchControls.clearAll();
});

function restartSoloRace(nextChar?: CharacterId): void {
  hasStartedAnyRace = true;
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
  raceHud.reset();
  resetAudioTrackers();
  raceHud.setNetworkStatus('offline', 1, false);
  pauseMenu.setNetRole('offline', false);
  chaseCamera.reset(getPlayerEntry(raceState).kart.pose);
  simAccumulator = 0;
  screenManager.resetTo('RACING');
}

function openSoloCharSelect(): void {
  gameplayStop();
  activeTournament = null;
  championshipFanfarePlayed = false;
  enterGridShowcase(charSelect.getSelectedCharacter());
  raceHud.reset();
  screenManager.resetTo('TITLE');
  screenManager.push('SOLO_SETUP');
}

function exitSoloToTitle(): void {
  gameplayStop();
  activeTournament = null;
  championshipFanfarePlayed = false;
  raceState.skillsEnabled = true;
  builtTrack.setEnergyPadsVisible(true);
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

// Start on Opening Screen (live Chaos Attract Mode) & initialize Poki SDK
screenManager.resetTo('TITLE');

const loadingFallbackTimer = window.setTimeout(() => {
  notifyLoadingFinished();
}, 4000);

void Promise.all([
  initPoki(),
  Promise.allSettled([propPreloadPromise, ...kartPreloadPromises]),
]).then(() => {
  window.clearTimeout(loadingFallbackTimer);
  notifyLoadingFinished();
});

Object.assign(window, {
  raceState,
  track,
  audioEngine,
  particlePool,
  screenManager,
  settingsStore,
  vehicleTuning: DEFAULT_VEHICLE_TUNING,
});

sceneManager.start((dt, elapsed) => {
  const adPlaying = isPokiAdPlaying();
  const simBlocked = adPlaying || rotateLocked;
  if (!simBlocked) {
    screenManager.pollGamepad(dt);
  }

  const topScreen = screenManager.current();
  const inRaceStack = screenManager.has('RACING');
  const isChaosMode =
    !inRaceStack &&
    (topScreen === 'TITLE' || topScreen === 'HOW_TO_PLAY' || topScreen === 'SETTINGS');
  const isShowcaseMode =
    !inRaceStack && (topScreen === 'SOLO_SETUP' || topScreen === 'TOURNAMENT_SETUP');
  const isSoloPaused = inRaceStack && topScreen !== 'RACING' && topScreen !== 'RESULTS';

  touchControls.setVisible(touchModeActive && topScreen === 'RACING' && !simBlocked);

  let input = { throttle: 0, brake: 0, steer: 0, drift: false, skill: false };

  if (isChaosMode && chaosState) {
    inputSampler.consumeResetPressed();
    if (!simBlocked) {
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
    }

    audioEngine.updateContinuous({
      active: false,
      speed: 0,
      isDrifting: false,
      isBoosting: false,
      isOffRoad: false,
    });

    const alpha = simBlocked ? 0 : simAccumulator / SIM_FIXED_DT;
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
    if (!simBlocked) {
      menuCamera.updateChaos(camTarget, dt);
      particlePool.update(dt);
      builtTrack.update(elapsed, sceneManager.camera.position);
    }
    skillViews.sync(raceState.skillWorld, elapsed);
    raceHud.updateToast(dt);
    debugHud.update({
      dt,
      renderer: sceneManager.renderer,
      race: raceState,
      input,
      netStats: OFFLINE_NET_STATS,
    });
    return;
  }

  if (isShowcaseMode) {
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

    const targetRacer = raceState.racers[raceState.playerSlot] ?? raceState.racers[0];
    sceneManager.setShadowTarget(
      targetRacer.kart.pose.position.x,
      targetRacer.kart.pose.position.y,
      targetRacer.kart.pose.position.z,
    );
    if (!simBlocked) {
      menuCamera.updateShowcase(targetRacer.kart.pose, dt);
      particlePool.update(dt);
      builtTrack.update(elapsed, sceneManager.camera.position);
    }
    skillViews.sync(raceState.skillWorld, elapsed);
    raceHud.updateToast(dt);
    debugHud.update({
      dt,
      renderer: sceneManager.renderer,
      race: raceState,
      input,
      netStats: OFFLINE_NET_STATS,
    });
    return;
  }

  // 3. Active Race / Pause / Results Mode
  const allowDrivingInput = topScreen === 'RACING' && !simBlocked;
  if (
    !simBlocked &&
    (allowDrivingInput || (topScreen === 'RESULTS' && !activeTournament)) &&
    inputSampler.consumeResetPressed()
  ) {
    void replayCurrentRaceWithBreak();
  } else if (!allowDrivingInput) {
    inputSampler.consumeResetPressed();
  }

  if (allowDrivingInput) {
    const kbInput = inputSampler.sample();
    if (touchControls.isVisible()) {
      const tInput = touchControls.sampleInput();
      const usingTouchBrake = tInput.brake > 0;
      input = {
        throttle: usingTouchBrake ? 0 : Math.max(kbInput.throttle, tInput.throttle),
        brake: Math.max(kbInput.brake, tInput.brake),
        steer: Math.abs(kbInput.steer) > Math.abs(tInput.steer) ? kbInput.steer : tInput.steer,
        drift: kbInput.drift || tInput.drift,
        skill: kbInput.skill || tInput.skill,
      };
    } else {
      input = kbInput;
    }
  }

  if (!isSoloPaused && !simBlocked) {
    const prevRacePhaseBeforeStep = raceState.phase;
    simAccumulator = Math.min(
      simAccumulator + dt,
      SIM_FIXED_DT * MAX_SIM_SUBSTEPS,
    );

    while (simAccumulator >= SIM_FIXED_DT) {
      stepRace(raceState, input, SIM_FIXED_DT, { isGuestClient: false });
      simAccumulator -= SIM_FIXED_DT;
    }

    const events = consumeSkillEvents(raceState);
    handleLocalFeedbackEvents(events);

    const player = getPlayerEntry(raceState);
    if (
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
    } else if (raceState.phase === 'racing' && prevRacePhaseBeforeStep === 'countdown') {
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

    if (touchControls.isVisible()) {
      const skillDef = SKILL_BY_RACER_ID[player.profile.id];
      const lockRem = getSkillStartLockRemaining(raceState);
      const isLocked =
        (raceState.phase === 'countdown' || raceState.phase === 'racing') &&
        lockRem > 0;
      const cd = player.kart.skillCooldown;
      const isReady = !isLocked && cd <= 0;
      const badgeText = isLocked
        ? lockRem <= RACE_START_SKILL_LOCK_SECONDS
          ? `${lockRem.toFixed(1)}S`
          : 'LOCK'
        : isReady
          ? 'SKILL'
          : `${cd.toFixed(1)}S`;
      touchControls.syncSkillState({
        visible: raceState.skillsEnabled,
        locked: isLocked,
        ready: isReady,
        badgeText,
        accentCss: skillDef?.accentCss ?? '#fbbf24',
        iconSvg: skillDef ? getSkillIconSvg(skillDef.id, 20) : '',
      });
    }
  } else {
    audioEngine.silenceContinuous();
  }

  if (!isSoloPaused && !simBlocked) {
    particlePool.update(dt);
    builtTrack.update(elapsed, sceneManager.camera.position);
  }

  const alpha = isSoloPaused || simBlocked ? 0 : simAccumulator / SIM_FIXED_DT;
  for (let idx = 0; idx < raceState.racers.length; idx++) {
    const racer = raceState.racers[idx];
    const view = kartViews.get(racer.profile.id);
    if (!view) continue;
    const pose = interpolateKartPose(racer.kart, alpha);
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
  if (!isSoloPaused && !simBlocked) {
    chaseCamera.update(
      playerRenderPose,
      player.kart.speed,
      player.kart.boostTimer > 0 || player.kart.dashTimer > 0,
      dt,
    );
  }

  raceHud.update(raceState, isSoloPaused || simBlocked ? 0 : dt, activeTournament);
  debugHud.update({
    dt,
    renderer: sceneManager.renderer,
    race: raceState,
    input,
    netStats: OFFLINE_NET_STATS,
  });
});

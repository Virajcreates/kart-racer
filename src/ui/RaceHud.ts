import { TOTAL_LAPS } from '../config/raceConfig.ts';
import {
  getSkillStartLockRemaining,
  RACE_START_SKILL_LOCK_SECONDS,
  SKILL_BY_RACER_ID,
  type SkillId,
} from '../config/skills.ts';
import { TRACKS_BY_ID } from '../config/tracks.ts';
import type { NetRole } from '../net/Protocol.ts';
import {
  getPlayerEntry,
  snapshotRoundStandings,
  type RaceState,
} from '../sim/RaceSim.ts';
import type { SkillEvent } from '../sim/SkillSystem.ts';
import {
  FASTEST_LAP_BONUS,
  getCurrentTournamentTrack,
  getPointsTableForGridSize,
  isTournamentComplete,
  sortTournamentStandings,
  TOURNAMENT_CALENDAR,
  type RoundDriverResult,
  type TournamentDriverStanding,
  type TournamentState,
} from '../sim/TournamentSim.ts';
import type { TrackData } from '../sim/TrackMath.ts';
import { getSkillIconSvg, UI_ICONS } from './icons.ts';
import { moveFocusInContainer, type UiNavAction } from './ScreenManager.ts';

function formatRaceTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const hundredths = Math.floor((clamped * 100) % 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

function formatOrdinal(rank: number): string {
  if (rank === 1) return '1ST';
  if (rank === 2) return '2ND';
  if (rank === 3) return '3RD';
  return `${rank}TH`;
}

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

const RING_RADIUS = 23;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const SPEED_ARC_LENGTH = 188.5; // Half-circle arc radius 60 -> pi * 60 = 188.495
const MINIMAP_SIZE = 148;

export class RaceHud {
  private readonly hudLayerEl: HTMLDivElement;
  private readonly topLeftEl: HTMLDivElement;
  private readonly lapValueEl: HTMLElement;
  private readonly timeValueEl: HTMLElement;
  private readonly netPillEl: HTMLDivElement;
  private readonly tournamentPillEl: HTMLDivElement;

  private readonly topRightEl: HTMLDivElement;
  private readonly rankBadgeEl: HTMLDivElement;
  private readonly rankValueEl: HTMLElement;
  private readonly rankDenomEl: HTMLElement;
  private readonly standingsListEl: HTMLElement;

  private readonly speedoEl: HTMLDivElement;
  private readonly speedArcFgEl: SVGPathElement;
  private readonly speedNumEl: HTMLElement;
  private readonly speedStateEl: HTMLElement;
  private readonly boostFillEl: HTMLDivElement;
  private readonly driftPipEls: HTMLSpanElement[];

  private readonly bannerEl: HTMLDivElement;
  private readonly wrongWayEl: HTMLDivElement;
  private readonly finishCountdownBannerEl: HTMLDivElement;
  private readonly alertPillEl: HTMLDivElement;
  private readonly muteToastEl: HTMLDivElement;
  private readonly speedLinesEl: HTMLDivElement;
  private readonly hitFlashEl: HTMLDivElement;

  private readonly skillWidgetEl: HTMLDivElement;
  private readonly skillRingCircleEl: SVGCircleElement;
  private readonly skillIconWrapEl: HTMLDivElement;
  private readonly skillTimerBadgeEl: HTMLElement;
  private readonly skillNameEl: HTMLElement;
  private readonly skillSubEl: HTMLElement;

  private readonly minimapCanvas: HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D;
  private track: TrackData;
  private mapScale = 1;
  private mapOffsetX = 0;
  private mapOffsetZ = 0;

  private readonly resultsOverlayEl: HTMLDivElement;
  private readonly resultsCardEl: HTMLDivElement;
  private readonly resultsSubEl: HTMLElement;
  private readonly resultsTitleEl: HTMLElement;
  private readonly resultsCountdownEl: HTMLDivElement;
  private readonly resultsGuestWaitEl: HTMLDivElement;
  private readonly resultsBodyEl: HTMLElement;
  private readonly resultsF1WrapEl: HTMLDivElement;
  private readonly nextRoundBtnEl: HTMLButtonElement;
  private readonly newChampBtnEl: HTMLButtonElement;
  private readonly restartBtnEl: HTMLButtonElement;
  private readonly changeRacerBtnEl: HTMLButtonElement;
  private readonly exitTitleBtnEl: HTMLButtonElement;
  private readonly roundLoadingOverlayEl: HTMLDivElement;
  private readonly roundLoadingTextEl: HTMLElement;

  private hudVisible = false;
  private resultsOpen = false;
  private wasStartLocked = true;
  private unlockAnimPlayed = false;
  private lastSkillWidgetVisible: boolean | null = null;
  private lastTournamentPillText = '';
  private lastSkillBadgeText = '';
  private lastSkillSubHtml = '';
  private lastSkillStroke = '';
  private lastSkillDashOffset = '';
  private lastSkillLocked: boolean | null = null;
  private lastSkillReady: boolean | null = null;
  private lastSkillActive: boolean | null = null;
  private lastFinishBannerSec = -1;
  private lastRank = -1;
  private lastRacerCount = -1;
  private lastLap = -1;
  private lastSkillId: SkillId | '' = '';
  private lastRespawnCount = 0;
  private lastBannerText = '';
  private lastStandingsSig = '';
  private lastResultsSig = '';
  private lastResultsTitle = '';
  private lastResultsSub = '';
  private lastResultsRank = -1;
  private lastResultsCountdown = '';
  private lastGuestWaitText = '';
  private lastRoundLoadingText = '';
  private lastResultsLocked: boolean | null = null;
  private lastResultsModeKey = '';
  private lapBannerTimer = 0;
  private lapBannerText = '';
  private alertTimer = 0;
  private alertText = '';
  private alertKind = 'info';
  private muteToastTimer = 0;
  private hitFlashTimer = 0;
  private reducedMotion = false;
  private rankPopTimeout = 0;

  private netRole: NetRole = 'offline';
  private humanCount = 1;
  private touchMode = false;

  constructor(
    container: HTMLElement,
    track: TrackData,
    onRestart: () => void,
    onChangeRacer: () => void,
    onExitToTitle: () => void,
    onNextRound?: () => void,
    onNewChampionship?: () => void,
  ) {
    this.track = track;
    this.computeMinimapBounds(track);

    this.hudLayerEl = document.createElement('div');
    this.hudLayerEl.id = 'race-hud-layer';
    this.hudLayerEl.style.display = 'none';
    container.appendChild(this.hudLayerEl);

    // Top-left: Checkered Lap + Timer + Network Pill
    this.topLeftEl = document.createElement('div');
    this.topLeftEl.id = 'hud-top-left';
    this.topLeftEl.innerHTML = `
      <div class="lap-timer-plate">
        <div class="plate-checker" aria-hidden="true"></div>
        <div class="lap-timer-inner">
          <div class="hud-lap-block">
            <span class="hud-micro-label">LAP</span>
            <span class="hud-lap-val" id="race-lap-val">1 / ${TOTAL_LAPS}</span>
          </div>
          <div class="hud-divider" aria-hidden="true"></div>
          <div class="hud-time-block">
            <span class="hud-micro-label">TIME</span>
            <span class="hud-time-val" id="race-time-val">00:00.00</span>
          </div>
        </div>
      </div>
      <div id="net-pill" data-role="offline"><span>SOLO GRAND PRIX</span></div>
      <div id="tournament-round-pill" style="display:none"><span>ROUND 1/5</span></div>
    `;
    this.hudLayerEl.appendChild(this.topLeftEl);

    // Top-right: Oversized Metallic Skewed Position Badge + Standings Strip
    this.topRightEl = document.createElement('div');
    this.topRightEl.id = 'hud-top-right';
    this.topRightEl.innerHTML = `
      <div class="position-badge" id="position-badge" data-rank="1">
        <div class="position-badge-inner">
          <span class="position-val" id="race-rank-val">1ST</span>
          <span class="position-denom" id="race-rank-denom">/ 5</span>
        </div>
      </div>
      <div class="race-standings" id="race-standings"></div>
    `;
    this.hudLayerEl.appendChild(this.topRightEl);

    // Bottom-left: Minimap + Angled Skill Module
    const bottomLeft = document.createElement('div');
    bottomLeft.id = 'bottom-left-hud';
    this.hudLayerEl.appendChild(bottomLeft);

    const minimapFrame = document.createElement('div');
    minimapFrame.className = 'minimap-frame';
    this.minimapCanvas = document.createElement('canvas');
    this.minimapCanvas.id = 'race-minimap';
    this.minimapCanvas.width = MINIMAP_SIZE;
    this.minimapCanvas.height = MINIMAP_SIZE;
    minimapFrame.appendChild(this.minimapCanvas);
    bottomLeft.appendChild(minimapFrame);
    this.minimapCtx = this.minimapCanvas.getContext('2d')!;

    this.skillWidgetEl = document.createElement('div');
    this.skillWidgetEl.id = 'skill-widget';
    this.skillWidgetEl.innerHTML = `
      <div class="skill-widget-inner">
        <div class="skill-ring-wrap">
          <svg class="skill-ring-svg" width="58" height="58" viewBox="0 0 58 58">
            <circle class="skill-ring-bg" cx="29" cy="29" r="${RING_RADIUS}" />
            <circle class="skill-ring-fg" id="skill-ring-fg" cx="29" cy="29" r="${RING_RADIUS}"
              stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}"
              stroke-dashoffset="0" />
          </svg>
          <div class="skill-icon-center" id="skill-icon-center"></div>
          <div class="skill-timer-badge" id="skill-timer-badge">RDY</div>
        </div>
        <div class="skill-info">
          <div class="skill-name" id="skill-name">TURBO DASH</div>
          <div class="skill-sub" id="skill-sub"><kbd>SHIFT</kbd> / <kbd>E</kbd> READY!</div>
        </div>
      </div>
    `;
    bottomLeft.appendChild(this.skillWidgetEl);

    // Bottom-right: Arcade Semicircular Speedometer + Boost Bar + Drift Pips
    this.speedoEl = document.createElement('div');
    this.speedoEl.id = 'hud-speedo';
    this.speedoEl.innerHTML = `
      <div class="speedo-plate">
        <svg class="speedo-arc-svg" viewBox="0 0 140 80" width="146" height="82" aria-hidden="true">
          <path class="speedo-arc-bg" d="M 10 70 A 60 60 0 0 1 130 70" />
          <path class="speedo-arc-fg" id="speedo-arc-fg" d="M 10 70 A 60 60 0 0 1 130 70"
            stroke-dasharray="${SPEED_ARC_LENGTH.toFixed(1)}"
            stroke-dashoffset="${SPEED_ARC_LENGTH.toFixed(1)}" />
        </svg>
        <div class="speedo-readout">
          <span class="speedo-num" id="speedo-num">0</span>
          <span class="speedo-unit">KM/H</span>
        </div>
        <div class="speedo-boost-bar">
          <div class="speedo-boost-fill" id="speedo-boost-fill"></div>
        </div>
        <div class="speedo-bottom-row">
          <div class="drift-pips" aria-label="Drift Charge Tiers">
            <span class="drift-pip is-t1" data-tier="1"></span>
            <span class="drift-pip is-t2" data-tier="2"></span>
            <span class="drift-pip is-t3" data-tier="3"></span>
          </div>
          <span class="speedo-state" id="speedo-state">ON TRACK</span>
        </div>
      </div>
    `;
    this.hudLayerEl.appendChild(this.speedoEl);

    // Center countdown / lap banner
    this.bannerEl = document.createElement('div');
    this.bannerEl.id = 'race-banner';
    this.bannerEl.style.display = 'none';
    this.hudLayerEl.appendChild(this.bannerEl);

    // Top-center Wrong-Way flashing warning banner
    this.wrongWayEl = document.createElement('div');
    this.wrongWayEl.id = 'wrong-way-banner';
    this.wrongWayEl.innerHTML = '<span>&#10226; WRONG WAY!</span>';
    this.wrongWayEl.style.display = 'none';
    this.hudLayerEl.appendChild(this.wrongWayEl);

    // Top-center 15s Online Finish Countdown banner (for racers still on track)
    this.finishCountdownBannerEl = document.createElement('div');
    this.finishCountdownBannerEl.id = 'finish-countdown-banner';
    this.finishCountdownBannerEl.style.display = 'none';
    this.hudLayerEl.appendChild(this.finishCountdownBannerEl);

    // Top-center skill event alert pill
    this.alertPillEl = document.createElement('div');
    this.alertPillEl.id = 'skill-alert';
    this.alertPillEl.style.display = 'none';
    this.hudLayerEl.appendChild(this.alertPillEl);

    // Tiny unobtrusive Mute Toast (lives on container so it works on any screen!)
    this.muteToastEl = document.createElement('div');
    this.muteToastEl.id = 'mute-toast';
    this.muteToastEl.style.display = 'none';
    container.appendChild(this.muteToastEl);

    // Speed-lines vignette & brief hit-flash overlays
    this.speedLinesEl = document.createElement('div');
    this.speedLinesEl.id = 'speed-lines';
    this.hudLayerEl.appendChild(this.speedLinesEl);

    this.hitFlashEl = document.createElement('div');
    this.hitFlashEl.id = 'hit-flash';
    this.hudLayerEl.appendChild(this.hitFlashEl);

    // Finish results modal
    this.resultsOverlayEl = document.createElement('div');
    this.resultsOverlayEl.id = 'race-results';
    this.resultsOverlayEl.style.display = 'none';
    this.resultsOverlayEl.innerHTML = `
      <div class="arcade-sheet results-card">
        <div class="results-header">
          <div class="sheet-checker" aria-hidden="true"></div>
          <div class="results-sub" id="results-sub">3-LAP GRAND PRIX FINISH</div>
          <h2 class="results-title" id="results-title">1ST PLACE!</h2>
          <div class="results-countdown-pill" id="results-countdown-pill" style="display:none"></div>
        </div>
        <div class="results-scroll">
          <div class="results-table" id="results-body"></div>
          <div class="results-f1-wrap" id="results-f1-wrap" style="display:none"></div>
        </div>
        <div class="results-footer">
          <div class="results-guest-wait" id="results-guest-wait" style="display:none"></div>
          <div class="results-actions">
            <button type="button" class="gp-hero-btn is-champ" id="results-next-round" style="display:none"><span>NEXT ROUND</span></button>
            <button type="button" class="gp-hero-btn is-champ" id="results-new-champ" style="display:none"><span>${UI_ICONS.trophy} NEW CHAMPIONSHIP</span></button>
            <button type="button" class="gp-hero-btn" id="results-restart"><span>RACE AGAIN <kbd class="hint-desktop">R</kbd></span></button>
            <button type="button" class="gp-action-btn is-cyan" id="results-change"><span>CHANGE RACER</span></button>
            <button type="button" class="gp-action-btn" id="results-exit"><span>TITLE SCREEN</span></button>
          </div>
        </div>
      </div>
    `;
    this.hudLayerEl.appendChild(this.resultsOverlayEl);
    this.resultsCardEl = this.resultsOverlayEl.querySelector('.results-card')!;
    this.resultsSubEl = this.resultsOverlayEl.querySelector('#results-sub')!;
    this.resultsCountdownEl = this.resultsOverlayEl.querySelector('#results-countdown-pill')!;
    this.resultsGuestWaitEl = this.resultsOverlayEl.querySelector('#results-guest-wait')!;

    this.roundLoadingOverlayEl = document.createElement('div');
    this.roundLoadingOverlayEl.id = 'round-loading-overlay';
    this.roundLoadingOverlayEl.style.display = 'none';
    this.roundLoadingOverlayEl.innerHTML = `
      <div class="round-loading-plate">
        <div class="sheet-checker" aria-hidden="true"></div>
        <div class="round-loading-text" id="round-loading-text">LOADING ROUND 1/5...</div>
      </div>
    `;
    container.appendChild(this.roundLoadingOverlayEl);
    this.roundLoadingTextEl = this.roundLoadingOverlayEl.querySelector('#round-loading-text')!;

    this.lapValueEl = this.topLeftEl.querySelector('#race-lap-val')!;
    this.timeValueEl = this.topLeftEl.querySelector('#race-time-val')!;
    this.netPillEl = this.topLeftEl.querySelector('#net-pill')!;
    this.tournamentPillEl = this.topLeftEl.querySelector('#tournament-round-pill')!;

    this.rankBadgeEl = this.topRightEl.querySelector('#position-badge')!;
    this.rankValueEl = this.topRightEl.querySelector('#race-rank-val')!;
    this.rankDenomEl = this.topRightEl.querySelector('#race-rank-denom')!;
    this.standingsListEl = this.topRightEl.querySelector('#race-standings')!;

    this.speedArcFgEl = this.speedoEl.querySelector('#speedo-arc-fg')!;
    this.speedNumEl = this.speedoEl.querySelector('#speedo-num')!;
    this.speedStateEl = this.speedoEl.querySelector('#speedo-state')!;
    this.boostFillEl = this.speedoEl.querySelector('#speedo-boost-fill')!;
    this.driftPipEls = Array.from(this.speedoEl.querySelectorAll<HTMLSpanElement>('.drift-pip'));

    this.skillRingCircleEl = this.skillWidgetEl.querySelector('#skill-ring-fg')!;
    this.skillIconWrapEl = this.skillWidgetEl.querySelector('#skill-icon-center')!;
    this.skillTimerBadgeEl = this.skillWidgetEl.querySelector('#skill-timer-badge')!;
    this.skillNameEl = this.skillWidgetEl.querySelector('#skill-name')!;
    this.skillSubEl = this.skillWidgetEl.querySelector('#skill-sub')!;

    this.resultsTitleEl = this.resultsOverlayEl.querySelector('#results-title')!;
    this.resultsBodyEl = this.resultsOverlayEl.querySelector('#results-body')!;
    this.resultsF1WrapEl = this.resultsOverlayEl.querySelector('#results-f1-wrap')!;
    this.nextRoundBtnEl = this.resultsOverlayEl.querySelector('#results-next-round')!;
    this.newChampBtnEl = this.resultsOverlayEl.querySelector('#results-new-champ')!;
    this.restartBtnEl = this.resultsOverlayEl.querySelector('#results-restart')!;
    this.changeRacerBtnEl = this.resultsOverlayEl.querySelector('#results-change')!;
    this.exitTitleBtnEl = this.resultsOverlayEl.querySelector('#results-exit')!;

    this.restartBtnEl.addEventListener('click', onRestart);
    this.changeRacerBtnEl.addEventListener('click', onChangeRacer);
    this.exitTitleBtnEl.addEventListener('click', onExitToTitle);
    this.nextRoundBtnEl.addEventListener('click', () => {
      onNextRound?.();
    });
    this.newChampBtnEl.addEventListener('click', () => {
      onNewChampionship?.();
    });
  }

  public setHudVisible(visible: boolean): void {
    this.hudVisible = visible;
    this.hudLayerEl.style.display = visible ? 'block' : 'none';
  }

  public isHudVisible(): boolean {
    return this.hudVisible;
  }

  public setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
    if (enabled) {
      this.speedLinesEl.style.opacity = '0';
      this.hitFlashEl.style.opacity = '0';
    }
  }

  public setTouchMode(enabled: boolean): void {
    if (this.touchMode === enabled) return;
    this.touchMode = enabled;
    this.lastSkillSubHtml = '';
  }

  public showMuteToast(muted: boolean): void {
    this.muteToastTimer = 1.4;
    this.muteToastEl.innerHTML = `${muted ? UI_ICONS.volumeMuted : UI_ICONS.volumeOn} <span>${muted ? 'AUDIO MUTED [M]' : 'AUDIO ON [M]'}</span>`;
    this.muteToastEl.dataset.muted = muted ? '1' : '0';
    this.muteToastEl.style.display = 'inline-flex';
  }

  public updateToast(dt: number): void {
    if (this.muteToastTimer > 0) {
      this.muteToastTimer = Math.max(0, this.muteToastTimer - dt);
      if (this.muteToastTimer === 0) {
        this.muteToastEl.style.display = 'none';
      }
    }
  }

  public setTrack(track: TrackData): void {
    this.track = track;
    this.computeMinimapBounds(track);
  }

  private computeMinimapBounds(track: TrackData): void {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const s of track.samples) {
      if (s.position.x < minX) minX = s.position.x;
      if (s.position.x > maxX) maxX = s.position.x;
      if (s.position.z < minZ) minZ = s.position.z;
      if (s.position.z > maxZ) maxZ = s.position.z;
    }
    const pad = 16;
    const spanX = Math.max(1, maxX - minX);
    const spanZ = Math.max(1, maxZ - minZ);
    this.mapScale = (MINIMAP_SIZE - pad * 2) / Math.max(spanX, spanZ);
    this.mapOffsetX =
      (MINIMAP_SIZE - spanX * this.mapScale) * 0.5 - minX * this.mapScale;
    this.mapOffsetZ =
      (MINIMAP_SIZE - spanZ * this.mapScale) * 0.5 - minZ * this.mapScale;
  }

  public triggerHitFlash(): void {
    if (this.reducedMotion) return;
    this.hitFlashTimer = 0.25;
  }

  public pushAlert(text: string, kind: 'info' | 'warn' | 'good', duration = 1.6): void {
    this.alertText = text;
    this.alertKind = kind;
    this.alertTimer = duration;
  }

  public handleSkillEvents(events: readonly SkillEvent[], playerId: string): void {
    for (const ev of events) {
      if (ev.type === 'shield_activate' && ev.racerId === playerId) {
        if ((ev.hitCount ?? 0) > 0) {
          this.pushAlert(`PULSE BLAST! HIT x${ev.hitCount}`, 'good', 1.8);
        } else {
          this.pushAlert('PULSE SHIELD ON!', 'good', 1.4);
        }
      } else if (ev.type === 'shield_block' && ev.racerId === playerId) {
        if ((ev.hitCount ?? 0) > 0) {
          this.pushAlert(`SHIELD BLOCKED! HIT x${ev.hitCount}`, 'good', 1.9);
        } else {
          this.pushAlert('SHIELD BLOCKED!', 'good', 1.8);
        }
      } else if (ev.type === 'knockback' && ev.targetId === playerId) {
        this.pushAlert('KNOCKED BACK!', 'warn', 1.5);
      } else if (ev.type === 'dash' && ev.racerId === playerId) {
        this.pushAlert('TURBO DASH!', 'good', 1.4);
      } else if (ev.type === 'phase_blink' && ev.racerId === playerId) {
        this.pushAlert('PHASE BLINK!', 'good', 1.2);
      } else if (ev.type === 'orb_hit' && ev.targetId === playerId) {
        this.pushAlert('HIT BY HOMING ORB!', 'warn', 1.6);
      } else if (ev.type === 'mine_hit' && ev.targetId === playerId) {
        this.pushAlert('SHOCK MINE HIT!', 'warn', 1.6);
      } else if (ev.type === 'energy_pad' && ev.racerId === playerId) {
        this.pushAlert('ENERGY PAD (-3.0s)', 'info', 1.1);
      }
    }
  }

  public setRoundLoading(loading: boolean, roundNumber = 1, trackName = ''): void {
    const nextText = loading
      ? `LOADING ROUND ${roundNumber}/${TOURNAMENT_CALENDAR.length}${trackName ? ` — ${trackName.toUpperCase()}` : ''}...`
      : '';
    if (nextText === this.lastRoundLoadingText) return;
    this.lastRoundLoadingText = nextText;
    if (loading) {
      this.roundLoadingTextEl.textContent = nextText;
      this.roundLoadingOverlayEl.style.display = 'flex';
    } else {
      this.roundLoadingOverlayEl.style.display = 'none';
    }
  }

  public setNetworkStatus(role: NetRole, humanCount: number, isTournament = false): void {
    this.netRole = role;
    this.humanCount = humanCount;
    if (role === 'offline') {
      this.netPillEl.innerHTML = isTournament
        ? '<span>WORLD GP CHAMPIONSHIP</span>'
        : '<span>SOLO GRAND PRIX</span>';
      this.netPillEl.dataset.role = isTournament ? 'champ' : 'offline';
    } else {
      const roleLabel = role === 'host' ? 'HOST' : 'GUEST';
      this.netPillEl.innerHTML = `<span>ONLINE (${humanCount}/4) &bull; ${roleLabel}</span>`;
      this.netPillEl.dataset.role = role;
    }

    if (role === 'guest') {
      this.restartBtnEl.style.display = 'none';
      this.changeRacerBtnEl.style.display = 'inline-flex';
      this.changeRacerBtnEl.innerHTML = isTournament ? '<span>LEAVE ROOM</span>' : '<span>LEAVE TO MENU</span>';
      this.exitTitleBtnEl.style.display = 'none';
    } else if (role === 'host') {
      this.restartBtnEl.style.display = isTournament ? 'none' : 'inline-flex';
      this.changeRacerBtnEl.style.display = 'inline-flex';
      this.changeRacerBtnEl.innerHTML = isTournament ? '<span>RETURN TO LOBBY</span>' : '<span>BACK TO LOBBY</span>';
      this.exitTitleBtnEl.style.display = 'none';
    } else if (isTournament) {
      this.restartBtnEl.style.display = 'none';
      this.changeRacerBtnEl.style.display = 'none';
      this.exitTitleBtnEl.style.display = 'inline-flex';
    } else {
      this.restartBtnEl.style.display = 'inline-flex';
      this.changeRacerBtnEl.style.display = 'inline-flex';
      this.changeRacerBtnEl.innerHTML = '<span>CHANGE RACER</span>';
      this.exitTitleBtnEl.style.display = 'inline-flex';
    }
  }

  public reset(): void {
    this.resultsOpen = false;
    this.wasStartLocked = true;
    this.unlockAnimPlayed = false;
    this.lastSkillWidgetVisible = null;
    this.lastTournamentPillText = '';
    this.lastSkillBadgeText = '';
    this.lastSkillSubHtml = '';
    this.lastSkillStroke = '';
    this.lastSkillDashOffset = '';
    this.lastSkillLocked = null;
    this.lastSkillReady = null;
    this.lastSkillActive = null;
    this.lastFinishBannerSec = -1;
    this.lastRank = -1;
    this.lastLap = -1;
    this.lastRespawnCount = 0;
    this.lastBannerText = '';
    this.lastStandingsSig = '';
    this.lastResultsSig = '';
    this.lastResultsTitle = '';
    this.lastResultsSub = '';
    this.lastResultsRank = -1;
    this.lastResultsCountdown = '';
    this.lastGuestWaitText = '';
    this.lastResultsLocked = null;
    this.lastResultsModeKey = '';
    this.lapBannerTimer = 0;
    this.lapBannerText = '';
    this.alertTimer = 0;
    this.alertText = '';
    this.hitFlashTimer = 0;
    this.tournamentPillEl.style.display = 'none';
    this.skillWidgetEl.classList.remove('is-locked', 'is-ready', 'is-active', 'is-unlock-pop');
    this.bannerEl.style.display = 'none';
    this.wrongWayEl.style.display = 'none';
    this.finishCountdownBannerEl.style.display = 'none';
    this.alertPillEl.style.display = 'none';
    this.speedLinesEl.style.opacity = '0';
    this.hitFlashEl.style.opacity = '0';
    this.resultsCountdownEl.style.display = 'none';
    this.resultsGuestWaitEl.style.display = 'none';
    this.resultsF1WrapEl.style.display = 'none';
    this.resultsBodyEl.style.display = 'flex';
    this.resultsCardEl.classList.remove('is-f1');
    this.nextRoundBtnEl.style.display = 'none';
    this.newChampBtnEl.style.display = 'none';
    this.resultsOverlayEl.style.display = 'none';
    this.restartBtnEl.disabled = false;
    this.changeRacerBtnEl.disabled = false;
  }

  private drawMinimap(state: Readonly<RaceState>): void {
    const ctx = this.minimapCtx;
    ctx.clearRect(0, 0, MINIMAP_SIZE, MINIMAP_SIZE);

    const toMapX = (x: number) => x * this.mapScale + this.mapOffsetX;
    const toMapY = (z: number) => z * this.mapScale + this.mapOffsetZ;

    const samples = this.track.samples;
    const step = 2;
    const segCount = Math.floor(samples.length / step);
    const isOrbital = this.track.id === 'orbital_tube';

    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < samples.length; i += step) {
      const y = samples[i].position.y;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const ySpan = Math.max(0.1, maxY - minY);
    const bandCount = ySpan > 3.0 ? 8 : 1;

    interface MinimapRun {
      readonly band: number;
      readonly startSeg: number;
      readonly endSeg: number;
      readonly avgYNorm: number;
    }

    const runs: MinimapRun[] = [];
    const getBand = (segIdx: number): number => {
      if (bandCount === 1) return 0;
      const a = samples[(segIdx * step) % samples.length];
      const b = samples[((segIdx + 1) * step) % samples.length];
      const midY = (a.position.y + b.position.y) * 0.5;
      return Math.min(bandCount - 1, Math.max(0, Math.floor(((midY - minY) / ySpan) * bandCount)));
    };

    let runStart = 0;
    let runBand = getBand(0);
    for (let segIdx = 1; segIdx < segCount; segIdx++) {
      const b = getBand(segIdx);
      if (b !== runBand) {
        runs.push({
          band: runBand,
          startSeg: runStart,
          endSeg: segIdx,
          avgYNorm: (runBand + 0.5) / bandCount,
        });
        runStart = segIdx;
        runBand = b;
      }
    }
    runs.push({
      band: runBand,
      startSeg: runStart,
      endSeg: segCount,
      avgYNorm: (runBand + 0.5) / bandCount,
    });
    runs.sort((a, b) => a.band - b.band);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const run of runs) {
      ctx.beginPath();
      for (let segIdx = run.startSeg; segIdx <= run.endSeg; segIdx++) {
        const s = samples[(segIdx * step) % samples.length];
        const mx = toMapX(s.position.x);
        const my = toMapY(s.position.z);
        if (segIdx === run.startSeg) ctx.moveTo(mx, my);
        else ctx.lineTo(mx, my);
      }

      ctx.lineWidth = 8.5;
      ctx.strokeStyle = 'rgba(8, 12, 22, 0.94)';
      ctx.stroke();

      ctx.lineWidth = 4.5;
      if (isOrbital) {
        const r = Math.round(28 + run.avgYNorm * 68);
        const g = Math.round(145 + run.avgYNorm * 95);
        const b = Math.round(190 + run.avgYNorm * 65);
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.95)`;
      } else {
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.78)';
      }
      ctx.stroke();
    }

    const start = samples[0];
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(
      toMapX(start.position.x - start.right.x * 8),
      toMapY(start.position.z - start.right.z * 8),
    );
    ctx.lineTo(
      toMapX(start.position.x + start.right.x * 8),
      toMapY(start.position.z + start.right.z * 8),
    );
    ctx.stroke();

    for (const mine of state.skillWorld.mines) {
      ctx.fillStyle = '#c084fc';
      ctx.beginPath();
      ctx.arc(toMapX(mine.position.x), toMapY(mine.position.z), 2.8, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const orb of state.skillWorld.orbs) {
      ctx.fillStyle = '#00f5ff';
      ctx.beginPath();
      ctx.arc(toMapX(orb.position.x), toMapY(orb.position.z), 3.4, 0, Math.PI * 2);
      ctx.fill();
    }

    const ordered = [...state.racers].sort((a) =>
      a.profile.id === state.playerId ? 1 : -1,
    );
    for (const r of ordered) {
      const mx = toMapX(r.kart.pose.position.x);
      const my = toMapY(r.kart.pose.position.z);
      const isPlayer = r.profile.id === state.playerId;

      ctx.fillStyle = hexToCss(r.profile.colorHex);
      ctx.beginPath();
      ctx.arc(mx, my, isPlayer ? 5.2 : 3.8, 0, Math.PI * 2);
      ctx.fill();

      if (isPlayer) {
        ctx.lineWidth = 2.0;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
    }
  }

  public handleResultsNavAction(action: UiNavAction): boolean {
    if (action === 'up' || action === 'down' || action === 'left' || action === 'right') {
      return moveFocusInContainer(this.resultsOverlayEl, action);
    }
    if (action === 'confirm') {
      const active = document.activeElement;
      if (active instanceof HTMLButtonElement) {
        active.click();
      } else if (this.nextRoundBtnEl.style.display !== 'none') {
        this.nextRoundBtnEl.click();
      } else if (this.newChampBtnEl.style.display !== 'none') {
        this.newChampBtnEl.click();
      } else if (this.restartBtnEl.style.display !== 'none') {
        this.restartBtnEl.click();
      } else {
        this.changeRacerBtnEl.click();
      }
      return true;
    }
    return false;
  }

  public update(
    state: Readonly<RaceState>,
    dt: number,
    tournament: Readonly<TournamentState> | null = null,
  ): void {
    this.updateToast(dt);
    if (!this.hudVisible) return;

    const player = getPlayerEntry(state);
    const kart = player.kart;
    const skillDef = SKILL_BY_RACER_ID[player.profile.id];

    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
      this.hitFlashEl.style.opacity = this.reducedMotion
        ? '0'
        : String(Math.min(0.65, (this.hitFlashTimer / 0.25) * 0.65));
    } else {
      this.hitFlashEl.style.opacity = '0';
    }

    const boostTier =
      state.phase === 'racing'
        ? kart.dashTimer > 0
          ? 'dash'
          : kart.boostTimer > 0
            ? kart.boostColorTier !== 'none'
              ? kart.boostColorTier
              : kart.onBoostPad
                ? 'pad'
                : 'blue'
            : 'none'
        : 'none';

    const visualBoostTier = this.reducedMotion ? 'none' : boostTier;
    this.speedLinesEl.dataset.boostTier = visualBoostTier;
    this.speedLinesEl.style.opacity =
      visualBoostTier === 'none'
        ? '0'
        : visualBoostTier === 'dash'
          ? '0.78'
          : visualBoostTier === 'purple'
            ? '0.74'
            : visualBoostTier === 'orange'
              ? '0.55'
              : visualBoostTier === 'pad'
                ? '0.5'
                : '0.36';

    if (state.racers.length !== this.lastRacerCount) {
      this.lastRacerCount = state.racers.length;
      this.rankDenomEl.textContent = `/ ${state.racers.length}`;
    }

    // Update oversized metallic Position badge with scale pulse on overtake
    if (player.rank !== this.lastRank) {
      const improved = this.lastRank !== -1 && player.rank < this.lastRank;
      this.lastRank = player.rank;
      this.rankValueEl.textContent = formatOrdinal(player.rank);
      this.rankBadgeEl.dataset.rank = String(player.rank);
      if (!this.reducedMotion && improved) {
        this.rankBadgeEl.classList.remove('is-pop');
        void this.rankBadgeEl.offsetWidth;
        this.rankBadgeEl.classList.add('is-pop');
        window.clearTimeout(this.rankPopTimeout);
        this.rankPopTimeout = window.setTimeout(() => {
          this.rankBadgeEl.classList.remove('is-pop');
        }, 380);
      }
    }

    // Update lap & trigger brief lap banner
    if (player.currentLap !== this.lastLap) {
      if (this.lastLap !== -1 && player.currentLap > this.lastLap && state.phase === 'racing') {
        this.lapBannerText =
          player.currentLap === TOTAL_LAPS ? 'FINAL LAP!' : `LAP ${player.currentLap} / ${TOTAL_LAPS}`;
        this.lapBannerTimer = 1.6;
      }
      this.lastLap = player.currentLap;
      this.lapValueEl.textContent = `${Math.min(player.currentLap, TOTAL_LAPS)} / ${TOTAL_LAPS}`;
    }

    this.timeValueEl.textContent = formatRaceTime(state.raceElapsed);

    // Speedometer + Boost Bar + Drift Tier Pips
    const kmh = Math.round(Math.abs(kart.speed) * 3.6);
    this.speedNumEl.textContent = String(kmh);
    const speedFrac = Math.min(1, Math.abs(kart.speed) / 56);
    const arcOffset = SPEED_ARC_LENGTH * (1 - speedFrac);
    this.speedArcFgEl.style.strokeDashoffset = arcOffset.toFixed(1);

    this.speedoEl.dataset.boostTier = boostTier;
    const boostPct =
      kart.dashTimer > 0
        ? Math.min(100, (kart.dashTimer / 1.6) * 100)
        : kart.boostTimer > 0
          ? Math.min(100, (kart.boostTimer / 1.75) * 100)
          : Math.round(speedFrac * 72);
    this.boostFillEl.style.width = `${boostPct.toFixed(1)}%`;

    for (let t = 0; t < this.driftPipEls.length; t++) {
      this.driftPipEls[t].classList.toggle('is-lit', kart.isDrifting && kart.driftTier >= t + 1);
    }

    if (kart.dashTimer > 0) {
      this.speedStateEl.textContent = 'TURBO DASH!';
      this.speedStateEl.style.color = '#ff453a';
    } else if (kart.boostTimer > 0) {
      this.speedStateEl.textContent =
        boostTier === 'purple'
          ? 'ULTRA BOOST'
          : boostTier === 'orange'
            ? 'SUPER BOOST'
            : boostTier === 'pad'
              ? 'PAD BOOST'
              : 'MINI TURBO';
      this.speedStateEl.style.color =
        boostTier === 'purple'
          ? '#e879f9'
          : boostTier === 'orange'
            ? '#fb923c'
            : boostTier === 'pad'
              ? '#00f5ff'
              : '#38bdf8';
    } else if (kart.isDrifting) {
      this.speedStateEl.textContent =
        kart.driftTier === 3
          ? 'DRIFT T3'
          : kart.driftTier === 2
            ? 'DRIFT T2'
            : kart.driftTier === 1
              ? 'DRIFT T1'
              : 'SLIDING';
      this.speedStateEl.style.color =
        kart.driftTier === 3
          ? '#c084fc'
          : kart.driftTier === 2
            ? '#f97316'
            : kart.driftTier === 1
              ? '#38bdf8'
              : '#f8fafc';
    } else if (kart.wallHitTimer > 0) {
      this.speedStateEl.textContent = 'WALL IMPACT';
      this.speedStateEl.style.color = '#f87171';
    } else if (kart.isOffRoad) {
      this.speedStateEl.textContent = 'OFF-ROAD';
      this.speedStateEl.style.color = '#86efac';
    } else {
      this.speedStateEl.textContent = 'ON TRACK';
      this.speedStateEl.style.color = '#cbd5e1';
    }

    // Tournament top-left header banner pill (dirty-checked)
    let nextTourneyPill = '';
    if (tournament) {
      const roundSpec = getCurrentTournamentTrack(tournament);
      const trackMeta = TRACKS_BY_ID[roundSpec.trackId];
      const rulesLabel = tournament.ruleset === 'no_skills' ? 'PURE GP' : 'COMBAT GP';
      const netPrefix = state.isOnlineMatch ? 'ONLINE • ' : '';
      nextTourneyPill = `${netPrefix}ROUND ${roundSpec.roundNumber}/${TOURNAMENT_CALENDAR.length} • ${trackMeta.name.toUpperCase()} • ${rulesLabel}`;
    }
    if (nextTourneyPill !== this.lastTournamentPillText) {
      this.lastTournamentPillText = nextTourneyPill;
      if (nextTourneyPill) {
        this.tournamentPillEl.textContent = nextTourneyPill;
        this.tournamentPillEl.style.display = 'inline-flex';
      } else {
        this.tournamentPillEl.style.display = 'none';
      }
    }

    // Skill Cooldown Module (cleanly hidden in Pure GP / skillsEnabled === false)
    if (this.lastSkillWidgetVisible !== state.skillsEnabled) {
      this.lastSkillWidgetVisible = state.skillsEnabled;
      this.skillWidgetEl.style.display = state.skillsEnabled ? '' : 'none';
    }
    if (state.skillsEnabled && skillDef) {
      if (this.lastSkillId !== skillDef.id) {
        this.lastSkillId = skillDef.id;
        this.skillIconWrapEl.innerHTML = getSkillIconSvg(skillDef.id, 22);
        this.skillIconWrapEl.style.color = skillDef.accentCss;
        this.skillNameEl.textContent = skillDef.name.toUpperCase();
        this.skillWidgetEl.style.setProperty('--skill-accent', skillDef.accentCss);
      }

      const startLockRem = getSkillStartLockRemaining(state);
      const isStartLocked =
        (state.phase === 'countdown' || state.phase === 'racing') &&
        startLockRem > 0;
      const cd = kart.skillCooldown;
      const isActive = kart.dashTimer > 0 || kart.shieldTimer > 0 || kart.phaseTimer > 0;
      const ready = !isStartLocked && cd <= 0;

      if (
        !this.unlockAnimPlayed &&
        this.wasStartLocked &&
        !isStartLocked &&
        state.phase === 'racing'
      ) {
        this.unlockAnimPlayed = true;
        this.skillWidgetEl.classList.add('is-unlock-pop');
      }
      this.wasStartLocked = isStartLocked;

      if (this.lastSkillLocked !== isStartLocked) {
        this.lastSkillLocked = isStartLocked;
        this.skillWidgetEl.classList.toggle('is-locked', isStartLocked);
      }
      const nextReadyState = ready && !isActive;
      if (this.lastSkillReady !== nextReadyState) {
        this.lastSkillReady = nextReadyState;
        this.skillWidgetEl.classList.toggle('is-ready', nextReadyState);
      }
      if (this.lastSkillActive !== isActive) {
        this.lastSkillActive = isActive;
        this.skillWidgetEl.classList.toggle('is-active', isActive);
      }

      let nextStroke: string;
      let nextOffset: string;
      let nextBadgeText: string;
      let nextSubHtml: string;

      if (isStartLocked) {
        const holdFrac =
          state.phase === 'countdown'
            ? 0
            : 1 - Math.min(1, startLockRem / RACE_START_SKILL_LOCK_SECONDS);
        nextStroke = '#94a3b8';
        nextOffset = (RING_CIRCUMFERENCE * (1 - holdFrac)).toFixed(1);
        nextBadgeText = `${startLockRem.toFixed(1)}S`;
        nextSubHtml =
          state.phase === 'countdown'
            ? 'LOCKED UNTIL GO'
            : `LOCKED ${startLockRem.toFixed(1)}s`;
      } else {
        nextStroke = skillDef.accentCss;
        const frac = ready ? 1 : 1 - Math.min(1, cd / skillDef.cooldownSeconds);
        nextOffset = (RING_CIRCUMFERENCE * (1 - frac)).toFixed(1);

        if (isActive) {
          const activeRem = Math.max(kart.dashTimer, kart.shieldTimer, kart.phaseTimer);
          nextBadgeText = `${activeRem.toFixed(1)}S`;
          nextSubHtml =
            kart.dashTimer > 0
              ? 'DASH ACTIVE!'
              : kart.phaseTimer > 0
                ? 'PHASE BLINK!'
                : 'SHIELD ACTIVE!';
        } else if (ready) {
          nextBadgeText = 'READY';
          nextSubHtml = this.touchMode
            ? 'TAP SKILL READY!'
            : '<kbd>SHIFT</kbd> / <kbd>E</kbd> READY!';
        } else {
          nextBadgeText = `${cd.toFixed(1)}S`;
          nextSubHtml = 'RECHARGING...';
        }
      }

      if (this.lastSkillStroke !== nextStroke) {
        this.lastSkillStroke = nextStroke;
        this.skillRingCircleEl.style.stroke = nextStroke;
      }
      if (this.lastSkillDashOffset !== nextOffset) {
        this.lastSkillDashOffset = nextOffset;
        this.skillRingCircleEl.style.strokeDashoffset = nextOffset;
      }
      if (this.lastSkillBadgeText !== nextBadgeText) {
        this.lastSkillBadgeText = nextBadgeText;
        this.skillTimerBadgeEl.textContent = nextBadgeText;
      }
      if (this.lastSkillSubHtml !== nextSubHtml) {
        this.lastSkillSubHtml = nextSubHtml;
        if (ready && !isActive && !isStartLocked) {
          this.skillSubEl.innerHTML = nextSubHtml;
        } else {
          this.skillSubEl.textContent = nextSubHtml;
        }
      }
    }

    // Wrong-way warning & auto-respawn callout
    if (kart.wrongWayRespawnCount > this.lastRespawnCount) {
      this.pushAlert('WRONG WAY — RETURNED TO TRACK', 'warn', 1.9);
    }
    this.lastRespawnCount = kart.wrongWayRespawnCount;

    const showWrongWay = state.phase === 'racing' && !player.finished && kart.isWrongWay;
    this.wrongWayEl.style.display = showWrongWay ? 'block' : 'none';
    this.wrongWayEl.classList.toggle('is-reduced-motion', this.reducedMotion);

    const showFinishCountdown =
      state.isOnlineMatch &&
      state.phase === 'racing' &&
      !player.finished &&
      state.finishCountdown !== null;
    if (showFinishCountdown) {
      const secs = Math.max(0, Math.ceil(state.finishCountdown ?? 0));
      if (secs !== this.lastFinishBannerSec) {
        this.lastFinishBannerSec = secs;
        this.finishCountdownBannerEl.innerHTML = `<span>FINISH IN ${secs}S!</span>`;
      }
      this.finishCountdownBannerEl.style.display = 'block';
    } else if (this.lastFinishBannerSec !== -1) {
      this.lastFinishBannerSec = -1;
      this.finishCountdownBannerEl.style.display = 'none';
    }

    // Incoming Homing Orb warning check
    let incomingOrb = false;
    for (const orb of state.skillWorld.orbs) {
      if (orb.targetId === state.playerId) {
        incomingOrb = true;
        break;
      }
    }

    if (this.alertTimer > 0) {
      this.alertTimer = Math.max(0, this.alertTimer - dt);
    }

    if (incomingOrb) {
      this.alertPillEl.textContent = 'INCOMING HOMING ORB!';
      this.alertPillEl.dataset.kind = 'warn';
      this.alertPillEl.style.display = 'block';
    } else if (this.alertTimer > 0 && this.alertText) {
      this.alertPillEl.textContent = this.alertText;
      this.alertPillEl.dataset.kind = this.alertKind;
      this.alertPillEl.style.display = 'block';
    } else {
      this.alertPillEl.style.display = 'none';
    }

    // Minimap update
    this.drawMinimap(state);

    // Standings strip
    const sorted = [...state.racers].sort((a, b) => a.rank - b.rank);
    const standingsSig = sorted
      .map((r) => `${r.profile.id}:${r.rank}:${r.currentLap}:${r.finished ? 1 : 0}:${r.dnf ? 1 : 0}`)
      .join('|');
    if (standingsSig !== this.lastStandingsSig) {
      this.lastStandingsSig = standingsSig;
      this.standingsListEl.innerHTML = sorted
        .map((r) => {
          const isYou = r.profile.id === state.playerId;
          const lapText = r.dnf ? 'DNF' : r.finished ? 'FIN' : `L${r.currentLap}`;
          return `
            <div class="standing-row ${isYou ? 'is-you' : ''}" style="--row-accent:${hexToCss(r.profile.colorHex)}">
              <span class="standing-rank">${r.rank}</span>
              <span class="standing-dot" style="background:${hexToCss(r.profile.colorHex)}"></span>
              <span class="standing-name">${r.displayName}${isYou ? ' (YOU)' : ''}</span>
              <span class="standing-lap">${lapText}</span>
            </div>
          `;
        })
        .join('');
    }

    // Center banner
    if (this.lapBannerTimer > 0) {
      this.lapBannerTimer = Math.max(0, this.lapBannerTimer - dt);
    }

    let nextBanner = '';
    let bannerKind = 'count';
    if (state.phase === 'countdown') {
      const ceilSec = Math.ceil(state.countdownTimer);
      nextBanner = String(Math.max(1, ceilSec));
      bannerKind = 'count';
    } else if (state.goBannerTimer > 0) {
      nextBanner = 'GO!';
      bannerKind = 'go';
    } else if (this.lapBannerTimer > 0 && state.phase === 'racing') {
      nextBanner = this.lapBannerText;
      bannerKind = player.currentLap === TOTAL_LAPS ? 'final' : 'lap';
    }

    if (nextBanner !== this.lastBannerText) {
      this.lastBannerText = nextBanner;
      if (nextBanner) {
        this.bannerEl.textContent = nextBanner;
        this.bannerEl.dataset.kind = bannerKind;
        this.bannerEl.style.display = 'block';
      } else {
        this.bannerEl.style.display = 'none';
      }
    }

    // Finish overlay (opens immediately when local player crosses Lap 3 OR race finishes)
    const shouldShowResults = player.finished || state.phase === 'finished';
    if (shouldShowResults && !this.resultsOpen) {
      this.resultsOpen = true;
      this.resultsOverlayEl.style.display = 'flex';
      if (tournament) {
        if (this.netRole === 'guest') {
          this.changeRacerBtnEl.focus();
        } else if (isTournamentComplete(tournament)) {
          this.newChampBtnEl.focus();
        } else {
          this.nextRoundBtnEl.focus();
        }
      } else if (this.restartBtnEl.style.display !== 'none' && !this.restartBtnEl.disabled) {
        this.restartBtnEl.focus();
      } else {
        this.changeRacerBtnEl.focus();
      }
    } else if (!shouldShowResults && this.resultsOpen) {
      this.resultsOpen = false;
      this.resultsOverlayEl.style.display = 'none';
    }

    if (shouldShowResults && tournament) {
      this.renderTournamentResults(state, tournament);
    } else if (shouldShowResults) {
      if (this.lastResultsModeKey !== 'single') {
        this.lastResultsModeKey = 'single';
        this.resultsCardEl.classList.remove('is-f1');
        this.resultsBodyEl.style.display = 'flex';
        this.resultsF1WrapEl.style.display = 'none';
        this.resultsGuestWaitEl.style.display = 'none';
        this.lastGuestWaitText = '';
        this.nextRoundBtnEl.style.display = 'none';
        this.newChampBtnEl.style.display = 'none';
        this.setNetworkStatus(this.netRole, this.humanCount, false);
      }

      if (this.lastResultsSub !== '3-LAP GRAND PRIX FINISH') {
        this.lastResultsSub = '3-LAP GRAND PRIX FINISH';
        this.resultsSubEl.textContent = this.lastResultsSub;
      }

      const nextResultsTitle = player.dnf
        ? `${formatOrdinal(player.rank)} PLACE — DNF`
        : player.rank === 1
          ? '1ST PLACE — VICTORY!'
          : `${formatOrdinal(player.rank)} PLACE`;
      if (nextResultsTitle !== this.lastResultsTitle) {
        this.lastResultsTitle = nextResultsTitle;
        this.resultsTitleEl.textContent = nextResultsTitle;
      }
      if (player.rank !== this.lastResultsRank) {
        this.lastResultsRank = player.rank;
        this.resultsTitleEl.dataset.rank = String(player.rank);
      }

      const waitingOnline = state.isOnlineMatch && state.phase !== 'finished';
      const nextCountdownText = waitingOnline
        ? `FINISHING IN ${state.finishCountdown !== null
          ? Math.max(0, Math.ceil(state.finishCountdown))
          : 15
        }S — FRIENDS STILL ON TRACK`
        : '';
      if (nextCountdownText !== this.lastResultsCountdown) {
        this.lastResultsCountdown = nextCountdownText;
        if (nextCountdownText) {
          this.resultsCountdownEl.textContent = nextCountdownText;
          this.resultsCountdownEl.style.display = 'inline-flex';
        } else {
          this.resultsCountdownEl.style.display = 'none';
        }
      }

      const lockHostActions = this.netRole === 'host' && waitingOnline;
      if (this.lastResultsLocked !== lockHostActions) {
        this.lastResultsLocked = lockHostActions;
        this.restartBtnEl.disabled = lockHostActions;
        this.changeRacerBtnEl.disabled = lockHostActions;
      }

      const resultsSig = sorted
        .map(
          (r, idx) =>
            `${idx}:${r.profile.id}:${r.rank}:${r.finished ? 1 : 0}:${r.dnf ? 'D' : r.finishTime !== null ? r.finishTime.toFixed(2) : 'R'}`,
        )
        .join('|');
      if (resultsSig !== this.lastResultsSig) {
        this.lastResultsSig = resultsSig;
        this.resultsBodyEl.innerHTML = sorted
          .map((r) => {
            const isYou = r.profile.id === state.playerId;
            const timeStr = r.dnf
              ? 'DNF'
              : r.finishTime !== null
                ? formatRaceTime(r.finishTime)
                : 'RACING...';
            const statusClass = r.dnf ? 'is-dnf' : r.finishTime === null ? 'is-racing' : '';
            const tag = isYou ? ' (YOU)' : r.isBot ? '' : ' (ONLINE)';
            return `
              <div class="result-row ${isYou ? 'is-you' : ''} ${statusClass}" data-rank="${r.rank}">
                <span class="result-rank">${formatOrdinal(r.rank)}</span>
                <span class="standing-dot" style="background:${hexToCss(r.profile.colorHex)}"></span>
                <span class="result-name">${r.displayName}${tag}</span>
                <span class="result-time">${timeStr}</span>
              </div>
            `;
          })
          .join('');
      }
    }
    void this.humanCount;
  }

  private renderTournamentResults(
    state: Readonly<RaceState>,
    tournament: Readonly<TournamentState>,
  ): void {
    const complete = isTournamentComplete(tournament);
    const roundSpec = getCurrentTournamentTrack(tournament);
    const trackMeta = TRACKS_BY_ID[roundSpec.trackId];
    const rulesLabel = tournament.ruleset === 'no_skills' ? 'PURE GP' : 'COMBAT GP';
    const isOnline = state.isOnlineMatch || this.netRole !== 'offline';
    const isGuest = this.netRole === 'guest';
    const isHost = this.netRole === 'host';

    const modeKey = `${this.netRole}:${isOnline ? 1 : 0}:${complete ? 'f1-final' : `f1-round-${tournament.currentRoundIndex}`
      }`;
    if (this.lastResultsModeKey !== modeKey) {
      this.lastResultsModeKey = modeKey;
      this.resultsCardEl.classList.add('is-f1');
      this.resultsBodyEl.style.display = 'none';
      this.resultsF1WrapEl.style.display = 'block';
      this.setNetworkStatus(this.netRole, this.humanCount, true);

      if (complete) {
        this.nextRoundBtnEl.style.display = 'none';
        this.newChampBtnEl.style.display = isGuest ? 'none' : 'inline-flex';
        if (!isGuest) {
          this.newChampBtnEl.focus();
        } else {
          this.changeRacerBtnEl.focus();
        }
      } else {
        const nextRoundSpec = TOURNAMENT_CALENDAR[tournament.currentRoundIndex + 1];
        const nextTrack = nextRoundSpec ? TRACKS_BY_ID[nextRoundSpec.trackId] : null;
        this.nextRoundBtnEl.innerHTML = nextTrack
          ? `<span>NEXT ROUND: ${nextTrack.name.toUpperCase()}</span>`
          : `<span>VIEW FINAL CEREMONY</span>`;
        this.nextRoundBtnEl.style.display = isGuest ? 'none' : 'inline-flex';
        this.newChampBtnEl.style.display = 'none';
        if (!isGuest) {
          this.nextRoundBtnEl.focus();
        } else {
          this.changeRacerBtnEl.focus();
        }
      }
    }

    const waitingOnline = isOnline && state.phase !== 'finished';
    const nextCountdownText = waitingOnline
      ? `FINISHING IN ${state.finishCountdown !== null
        ? Math.max(0, Math.ceil(state.finishCountdown))
        : 15
      }S — FRIENDS STILL ON TRACK`
      : '';
    if (nextCountdownText !== this.lastResultsCountdown) {
      this.lastResultsCountdown = nextCountdownText;
      if (nextCountdownText) {
        this.resultsCountdownEl.textContent = nextCountdownText;
        this.resultsCountdownEl.style.display = 'inline-flex';
      } else {
        this.resultsCountdownEl.style.display = 'none';
      }
    }

    const nextGuestWait = isGuest
      ? complete
        ? 'WAITING FOR HOST...'
        : `WAITING FOR HOST TO START ROUND ${Math.min(TOURNAMENT_CALENDAR.length, roundSpec.roundNumber + 1)}...`
      : '';
    if (nextGuestWait !== this.lastGuestWaitText) {
      this.lastGuestWaitText = nextGuestWait;
      if (nextGuestWait) {
        this.resultsGuestWaitEl.textContent = nextGuestWait;
        this.resultsGuestWaitEl.style.display = 'inline-flex';
      } else {
        this.resultsGuestWaitEl.style.display = 'none';
      }
    }

    const lockHostActions = isHost && (waitingOnline || !tournament.roundRecorded);
    if (this.lastResultsLocked !== lockHostActions) {
      this.lastResultsLocked = lockHostActions;
      this.nextRoundBtnEl.disabled = lockHostActions;
      this.newChampBtnEl.disabled = lockHostActions;
      this.changeRacerBtnEl.disabled = lockHostActions;
    }

    if (complete) {
      const playerIdx = tournament.standings.findIndex((s) => s.isPlayer);
      const champRank = playerIdx >= 0 ? playerIdx + 1 : 1;
      const nextSub = `${isOnline ? 'ONLINE ' : ''}WORLD GP CHAMPIONSHIP FINAL STANDINGS • ${rulesLabel}`;
      if (nextSub !== this.lastResultsSub) {
        this.lastResultsSub = nextSub;
        this.resultsSubEl.textContent = nextSub;
      }
      const nextTitle =
        champRank === 1
          ? 'WORLD GP CHAMPION!'
          : `${formatOrdinal(champRank)} IN CHAMPIONSHIP`;
      if (nextTitle !== this.lastResultsTitle) {
        this.lastResultsTitle = nextTitle;
        this.resultsTitleEl.textContent = nextTitle;
      }
      if (champRank !== this.lastResultsRank) {
        this.lastResultsRank = champRank;
        this.resultsTitleEl.dataset.rank = String(champRank);
      }

      const finalSig = `final:${tournament.standings
        .map((s) => `${s.seatIndex}:${s.characterId}:${s.name}:${s.isBot ? 1 : 0}:${s.points}:${s.wins}:${s.fastestLaps}:${s.roundRanks.join(',')}`)
        .join('|')}`;
      if (finalSig !== this.lastResultsSig) {
        this.lastResultsSig = finalSig;
        const podiumHtml = tournament.standings
          .slice(0, 3)
          .map((d, idx) => {
            const rank = idx + 1;
            const colorCss = hexToCss(d.colorHex);
            return `
              <div class="f1-podium-slot is-p${rank} ${d.isPlayer ? 'is-you' : ''}" style="--driver-accent:${colorCss}">
                <div class="f1-podium-rank">${formatOrdinal(rank)}</div>
                <div class="f1-podium-name">${d.name.toUpperCase()}${d.isPlayer ? ' (YOU)' : ''}</div>
                <div class="f1-podium-pts">${d.points} PTS &bull; ${d.wins}W</div>
              </div>
            `;
          })
          .join('');

        const tableRowsHtml = tournament.standings
          .map((d, idx) => {
            const rank = idx + 1;
            const roundBadges = d.roundRanks
              .map((r) => `<span class="f1-r-badge is-r${r <= 3 ? r : 'n'}">${r}</span>`)
              .join('');
            return `
              <div class="f1-row f1-final-row ${d.isPlayer ? 'is-you' : ''}" data-rank="${rank}">
                <span class="f1-pos">${formatOrdinal(rank)}</span>
                <span class="standing-dot" style="background:${hexToCss(d.colorHex)}"></span>
                <span class="f1-driver">${d.name.toUpperCase()}${d.isPlayer ? ' (YOU)' : ''}</span>
                <span class="f1-rounds-strip">${roundBadges}</span>
                <span class="f1-stat">${d.wins}W</span>
                <span class="f1-stat">${d.podiums}P</span>
                <span class="f1-stat">${d.fastestLaps}FL</span>
                <span class="f1-total-pts">${d.points}</span>
              </div>
            `;
          })
          .join('');

        this.resultsF1WrapEl.innerHTML = `
          <div class="f1-podium-strip">${podiumHtml}</div>
          <div class="f1-panel f1-final-table-panel">
            <div class="f1-panel-head">
              <span>FINAL DRIVER STANDINGS</span>
              <span>POS &bull; ROUNDS &bull; W &bull; POD &bull; FL &bull; PTS</span>
            </div>
            <div class="f1-list">${tableRowsHtml}</div>
          </div>
        `;
      }
      return;
    }

    // Rounds 1-4 (or Round 5 before all racers finish): Live Round Result + Live Championship Standings
    const pointsTable = getPointsTableForGridSize(tournament.standings.length);
    const roundResults: RoundDriverResult[] = tournament.roundRecorded
      ? tournament.lastRoundResults
      : snapshotRoundStandings(state).map((entry) => {
        const basePoints = pointsTable[entry.rank - 1] ?? 0;
        const fastestLapPoints = entry.gotFastestLap ? FASTEST_LAP_BONUS : 0;
        return {
          ...entry,
          basePoints,
          fastestLapPoints,
          pointsEarned: basePoints + fastestLapPoints,
        };
      });

    const liveStandings: TournamentDriverStanding[] = tournament.roundRecorded
      ? tournament.standings
      : sortTournamentStandings(
        tournament.standings.map((d) => {
          const rr =
            roundResults.find((x) => x.slot === d.seatIndex) ??
            roundResults.find((x) => x.characterId === d.characterId);
          const deltaPts = rr?.pointsEarned ?? 0;
          const winInc = rr && rr.rank === 1 ? 1 : 0;
          const podInc = rr && rr.rank <= 3 ? 1 : 0;
          const flInc = rr && rr.gotFastestLap ? 1 : 0;
          return {
            ...d,
            points: d.points + deltaPts,
            lastRoundPoints: deltaPts,
            lastRoundRank: rr?.rank ?? d.lastRoundRank,
            gotFastestLapThisRound: rr?.gotFastestLap ?? false,
            wins: d.wins + winInc,
            podiums: d.podiums + podInc,
            fastestLaps: d.fastestLaps + flInc,
            totalRaceTime: d.totalRaceTime + (rr?.finishTime ?? 0),
            roundRanks: rr ? [...d.roundRanks, rr.rank] : [...d.roundRanks],
          };
        }),
      );

    const playerRound = roundResults.find((r) => r.isPlayer);
    const pRank = playerRound?.rank ?? 1;
    const nextSub = `${isOnline ? 'ONLINE • ' : ''}ROUND ${roundSpec.roundNumber} / ${TOURNAMENT_CALENDAR.length} • ${trackMeta.name.toUpperCase()} • ${rulesLabel}`;
    if (nextSub !== this.lastResultsSub) {
      this.lastResultsSub = nextSub;
      this.resultsSubEl.textContent = nextSub;
    }
    const nextTitle =
      pRank === 1
        ? `R${roundSpec.roundNumber} VICTORY! (+${playerRound?.pointsEarned ?? 25} PTS)`
        : playerRound?.dnf
          ? `R${roundSpec.roundNumber}: ${formatOrdinal(pRank)} — DNF (+${playerRound.pointsEarned} PTS)`
          : `R${roundSpec.roundNumber}: ${formatOrdinal(pRank)} PLACE (+${playerRound?.pointsEarned ?? 0} PTS)`;
    if (nextTitle !== this.lastResultsTitle) {
      this.lastResultsTitle = nextTitle;
      this.resultsTitleEl.textContent = nextTitle;
    }
    if (pRank !== this.lastResultsRank) {
      this.lastResultsRank = pRank;
      this.resultsTitleEl.dataset.rank = String(pRank);
    }

    const sig = `r:${tournament.currentRoundIndex}:${tournament.roundRecorded ? 1 : 0}:${roundResults
      .map((r) => `${r.slot}:${r.characterId}:${r.name}:${r.rank}:${r.dnf ? 'D' : r.finished ? r.finishTime.toFixed(2) : 'R'}:${r.gotFastestLap ? 1 : 0}`)
      .join('|')}:${liveStandings.map((d) => `${d.seatIndex}:${d.name}:${d.points}`).join(',')}`;
    if (sig !== this.lastResultsSig) {
      this.lastResultsSig = sig;
      const leaderPts = liveStandings[0]?.points ?? 0;

      const roundRowsHtml = roundResults
        .map((r) => {
          const racer =
            state.racers[r.slot] ??
            state.racers.find((rc) => rc.profile.characterId === r.characterId);
          const colorCss = racer ? hexToCss(racer.profile.colorHex) : '#f8fafc';
          const timeText = r.dnf ? 'DNF' : r.finished ? formatRaceTime(r.finishTime) : 'RACING...';
          const statusClass = r.dnf ? 'is-dnf' : r.finished ? '' : 'is-racing';
          const flBadge = r.gotFastestLap
            ? '<span class="f1-fl-badge">FL +1</span>'
            : '';
          return `
            <div class="f1-row ${r.isPlayer ? 'is-you' : ''} ${statusClass}" data-rank="${r.rank}">
              <span class="f1-pos">${formatOrdinal(r.rank)}</span>
              <span class="standing-dot" style="background:${colorCss}"></span>
              <span class="f1-driver">${r.name.toUpperCase()}${r.isPlayer ? ' (YOU)' : ''}</span>
              ${flBadge}
              <span class="f1-time">${timeText}</span>
              <span class="f1-gain">+${r.pointsEarned}</span>
            </div>
          `;
        })
        .join('');

      const standingRowsHtml = liveStandings
        .map((d, idx) => {
          const pos = idx + 1;
          const gap = pos === 1 ? 'LEADER' : `-${leaderPts - d.points} PTS`;
          return `
            <div class="f1-row ${d.isPlayer ? 'is-you' : ''}" data-rank="${pos}">
              <span class="f1-pos">${formatOrdinal(pos)}</span>
              <span class="standing-dot" style="background:${hexToCss(d.colorHex)}"></span>
              <span class="f1-driver">${d.name.toUpperCase()}${d.isPlayer ? ' (YOU)' : ''}</span>
              <span class="f1-wins">${d.wins}W</span>
              <span class="f1-delta">+${d.lastRoundPoints}</span>
              <span class="f1-total-pts">${d.points}</span>
              <span class="f1-gap ${pos === 1 ? 'is-leader' : ''}">${gap}</span>
            </div>
          `;
        })
        .join('');

      this.resultsF1WrapEl.innerHTML = `
        <div class="f1-results-grid">
          <section class="f1-panel f1-round-panel">
            <div class="f1-panel-head">
              <span>ROUND ${roundSpec.roundNumber} RESULT</span>
              <span>POS &bull; TIME &bull; PTS</span>
            </div>
            <div class="f1-list">${roundRowsHtml}</div>
          </section>
          <section class="f1-panel f1-standings-panel">
            <div class="f1-panel-head">
              <span>GP STANDINGS</span>
              <span>W &bull; &Delta; &bull; PTS &bull; GAP</span>
            </div>
            <div class="f1-list">${standingRowsHtml}</div>
          </section>
        </div>
      `;
    }
  }

  public dispose(): void {
    window.clearTimeout(this.rankPopTimeout);
    this.hudLayerEl.remove();
    this.muteToastEl.remove();
    this.roundLoadingOverlayEl.remove();
  }
}

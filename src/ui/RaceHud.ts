import { TOTAL_LAPS } from '../config/raceConfig.ts';
import { SKILL_BY_RACER_ID } from '../config/skills.ts';
import type { NetRole } from '../net/Protocol.ts';
import { getPlayerEntry, type RaceState } from '../sim/RaceSim.ts';
import type { SkillEvent } from '../sim/SkillSystem.ts';
import type { TrackData } from '../sim/TrackMath.ts';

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

const RING_RADIUS = 24;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const MINIMAP_SIZE = 148;

export class RaceHud {
  private readonly panelEl: HTMLDivElement;
  private readonly rankValueEl: HTMLElement;
  private readonly lapValueEl: HTMLElement;
  private readonly timeValueEl: HTMLElement;
  private readonly standingsListEl: HTMLElement;

  private readonly bannerEl: HTMLDivElement;
  private readonly wrongWayEl: HTMLDivElement;
  private readonly alertPillEl: HTMLDivElement;
  private readonly netPillEl: HTMLDivElement;
  private readonly speedLinesEl: HTMLDivElement;
  private readonly hitFlashEl: HTMLDivElement;
  private readonly audioControlsEl: HTMLDivElement;
  private readonly muteBtnEl: HTMLButtonElement;
  private readonly volSliderEl: HTMLInputElement;
  private readonly motionBtnEl: HTMLButtonElement;

  private readonly skillWidgetEl: HTMLDivElement;
  private readonly skillRingCircleEl: SVGCircleElement;
  private readonly skillCenterTextEl: HTMLElement;
  private readonly skillNameEl: HTMLElement;
  private readonly skillSubEl: HTMLElement;

  private readonly minimapCanvas: HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D;
  private track: TrackData;
  private mapScale = 1;
  private mapOffsetX = 0;
  private mapOffsetZ = 0;

  private readonly resultsOverlayEl: HTMLDivElement;
  private readonly resultsTitleEl: HTMLElement;
  private readonly resultsBodyEl: HTMLElement;
  private readonly restartBtnEl: HTMLButtonElement;
  private readonly changeRacerBtnEl: HTMLButtonElement;

  private lastPhase = '';
  private lastRank = -1;
  private lastLap = -1;
  private lastRespawnCount = 0;
  private lastBannerText = '';
  private lastStandingsSig = '';
  private lastResultsSig = '';
  private lapBannerTimer = 0;
  private lapBannerText = '';
  private alertTimer = 0;
  private alertText = '';
  private alertKind = 'info';
  private hitFlashTimer = 0;
  private reducedMotion = false;

  constructor(
    container: HTMLElement,
    track: TrackData,
    onRestart: () => void,
    onChangeRacer: () => void,
    onToggleMute: () => void,
    onVolumeChange: (v: number) => void,
    onToggleReducedMotion: () => void,
  ) {
    this.track = track;
    this.computeMinimapBounds(track);

    // Top-right race panel
    this.panelEl = document.createElement('div');
    this.panelEl.id = 'race-panel';
    this.panelEl.innerHTML = `
      <div class="race-top-row">
        <div class="race-rank"><span id="race-rank-val">1ST</span><span class="race-rank-total"> / 4</span></div>
        <div class="race-meta">
          <div class="race-lap" id="race-lap-val">LAP 1 / ${TOTAL_LAPS}</div>
          <div class="race-time" id="race-time-val">00:00.00</div>
        </div>
      </div>
      <div class="race-standings" id="race-standings"></div>
    `;
    container.appendChild(this.panelEl);

    // Bottom-left Minimap + Skill Cooldown Ring stack
    const bottomLeft = document.createElement('div');
    bottomLeft.id = 'bottom-left-hud';
    container.appendChild(bottomLeft);

    this.minimapCanvas = document.createElement('canvas');
    this.minimapCanvas.id = 'race-minimap';
    this.minimapCanvas.width = MINIMAP_SIZE;
    this.minimapCanvas.height = MINIMAP_SIZE;
    bottomLeft.appendChild(this.minimapCanvas);
    this.minimapCtx = this.minimapCanvas.getContext('2d')!;

    this.skillWidgetEl = document.createElement('div');
    this.skillWidgetEl.id = 'skill-widget';
    this.skillWidgetEl.innerHTML = `
      <div class="skill-ring-wrap">
        <svg class="skill-ring-svg" width="60" height="60" viewBox="0 0 60 60">
          <circle class="skill-ring-bg" cx="30" cy="30" r="${RING_RADIUS}" />
          <circle class="skill-ring-fg" id="skill-ring-fg" cx="30" cy="30" r="${RING_RADIUS}"
            stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}"
            stroke-dashoffset="0" />
        </svg>
        <div class="skill-center-text" id="skill-center-text">READY</div>
      </div>
      <div class="skill-info">
        <div class="skill-name" id="skill-name">Turbo Dash</div>
        <div class="skill-sub" id="skill-sub">[SHIFT / E] CAST</div>
      </div>
    `;
    bottomLeft.appendChild(this.skillWidgetEl);

    // Center countdown / lap banner
    this.bannerEl = document.createElement('div');
    this.bannerEl.id = 'race-banner';
    this.bannerEl.style.display = 'none';
    container.appendChild(this.bannerEl);

    // Top-center Wrong-Way flashing warning banner
    this.wrongWayEl = document.createElement('div');
    this.wrongWayEl.id = 'wrong-way-banner';
    this.wrongWayEl.textContent = '⟲ WRONG WAY!';
    this.wrongWayEl.style.display = 'none';
    container.appendChild(this.wrongWayEl);

    // Top-center skill event alert pill + net role status pill
    this.netPillEl = document.createElement('div');
    this.netPillEl.id = 'net-pill';
    this.netPillEl.textContent = 'SOLO | OFFLINE';
    container.appendChild(this.netPillEl);

    this.alertPillEl = document.createElement('div');
    this.alertPillEl.id = 'skill-alert';
    this.alertPillEl.style.display = 'none';
    container.appendChild(this.alertPillEl);

    // Speed-lines vignette & brief hit-flash overlays
    this.speedLinesEl = document.createElement('div');
    this.speedLinesEl.id = 'speed-lines';
    container.appendChild(this.speedLinesEl);

    this.hitFlashEl = document.createElement('div');
    this.hitFlashEl.id = 'hit-flash';
    container.appendChild(this.hitFlashEl);

    // Compact Audio + Reduced Motion bar (top-left under Debug HUD or top-right)
    this.audioControlsEl = document.createElement('div');
    this.audioControlsEl.id = 'audio-controls';
    this.audioControlsEl.innerHTML = `
      <button type="button" class="ctrl-btn" id="hud-mute-btn" title="Mute [M]">SFX ON</button>
      <input type="range" class="ctrl-slider" id="hud-vol-slider" min="0" max="100" value="70" aria-label="Volume" />
      <button type="button" class="ctrl-btn" id="hud-motion-btn" title="Reduced Motion">MOTION: FULL</button>
    `;
    container.appendChild(this.audioControlsEl);

    this.muteBtnEl = this.audioControlsEl.querySelector('#hud-mute-btn')!;
    this.volSliderEl = this.audioControlsEl.querySelector('#hud-vol-slider')!;
    this.motionBtnEl = this.audioControlsEl.querySelector('#hud-motion-btn')!;

    this.muteBtnEl.addEventListener('click', onToggleMute);
    this.volSliderEl.addEventListener('input', () => {
      onVolumeChange(Number(this.volSliderEl.value) / 100);
    });
    this.motionBtnEl.addEventListener('click', onToggleReducedMotion);

    // Finish results modal
    this.resultsOverlayEl = document.createElement('div');
    this.resultsOverlayEl.id = 'race-results';
    this.resultsOverlayEl.style.display = 'none';
    this.resultsOverlayEl.innerHTML = `
      <div class="results-card">
        <div class="results-kicker">3-LAP GRAND PRIX COMPLETE</div>
        <h2 class="results-title" id="results-title">FINISHED</h2>
        <div class="results-table" id="results-body"></div>
        <div class="results-actions">
          <button type="button" class="results-restart" id="results-restart">Race Again [R]</button>
          <button type="button" class="results-change" id="results-change">Change Racer</button>
        </div>
      </div>
    `;
    container.appendChild(this.resultsOverlayEl);

    this.rankValueEl = this.panelEl.querySelector('#race-rank-val')!;
    this.lapValueEl = this.panelEl.querySelector('#race-lap-val')!;
    this.timeValueEl = this.panelEl.querySelector('#race-time-val')!;
    this.standingsListEl = this.panelEl.querySelector('#race-standings')!;
    this.skillRingCircleEl = this.skillWidgetEl.querySelector('#skill-ring-fg')!;
    this.skillCenterTextEl = this.skillWidgetEl.querySelector('#skill-center-text')!;
    this.skillNameEl = this.skillWidgetEl.querySelector('#skill-name')!;
    this.skillSubEl = this.skillWidgetEl.querySelector('#skill-sub')!;
    this.resultsTitleEl = this.resultsOverlayEl.querySelector('#results-title')!;
    this.resultsBodyEl = this.resultsOverlayEl.querySelector('#results-body')!;
    this.restartBtnEl = this.resultsOverlayEl.querySelector('#results-restart')!;
    this.changeRacerBtnEl = this.resultsOverlayEl.querySelector('#results-change')!;

    this.restartBtnEl.addEventListener('click', onRestart);
    this.changeRacerBtnEl.addEventListener('click', onChangeRacer);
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

  public syncAudioAndMotion(
    muted: boolean,
    volume: number,
    reducedMotion: boolean,
  ): void {
    this.reducedMotion = reducedMotion;
    this.muteBtnEl.textContent = muted ? 'MUTED [M]' : 'SFX ON [M]';
    this.muteBtnEl.classList.toggle('is-muted', muted);
    this.volSliderEl.value = String(Math.round(volume * 100));
    this.motionBtnEl.textContent = reducedMotion ? 'MOTION: REDUCED' : 'MOTION: FULL';
    this.motionBtnEl.classList.toggle('is-reduced', reducedMotion);
    if (reducedMotion) {
      this.speedLinesEl.style.opacity = '0';
      this.hitFlashEl.style.opacity = '0';
    }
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
      } else if (ev.type === 'orb_hit' && ev.targetId === playerId) {
        this.pushAlert('HIT BY HOMING ORB!', 'warn', 1.6);
      } else if (ev.type === 'mine_hit' && ev.targetId === playerId) {
        this.pushAlert('SHOCK MINE HIT!', 'warn', 1.6);
      } else if (ev.type === 'energy_pad' && ev.racerId === playerId) {
        this.pushAlert('ENERGY PAD (-3.0s)', 'info', 1.1);
      }
    }
  }

  private netRole: NetRole = 'offline';
  private humanCount = 1;

  public setNetworkStatus(role: NetRole, humanCount: number): void {
    this.netRole = role;
    this.humanCount = humanCount;
    if (role === 'offline') {
      this.netPillEl.textContent = 'SOLO | OFFLINE';
      this.netPillEl.dataset.role = 'offline';
    } else {
      const roleLabel = role === 'host' ? 'HOST' : 'GUEST';
      this.netPillEl.textContent = `ONLINE (${humanCount}/4) | ${roleLabel}`;
      this.netPillEl.dataset.role = role;
    }
    if (role === 'guest') {
      this.restartBtnEl.style.display = 'none';
      this.changeRacerBtnEl.textContent = 'Leave to Menu';
    } else {
      this.restartBtnEl.style.display = 'inline-block';
      this.changeRacerBtnEl.textContent = role === 'host' ? 'Back to Lobby' : 'Change Racer';
    }
  }

  public reset(): void {
    this.lastPhase = '';
    this.lastRank = -1;
    this.lastLap = -1;
    this.lastRespawnCount = 0;
    this.lastBannerText = '';
    this.lastStandingsSig = '';
    this.lastResultsSig = '';
    this.lapBannerTimer = 0;
    this.lapBannerText = '';
    this.alertTimer = 0;
    this.alertText = '';
    this.hitFlashTimer = 0;
    this.bannerEl.style.display = 'none';
    this.wrongWayEl.style.display = 'none';
    this.alertPillEl.style.display = 'none';
    this.speedLinesEl.style.opacity = '0';
    this.hitFlashEl.style.opacity = '0';
    this.resultsOverlayEl.style.display = 'none';
  }

  private drawMinimap(state: Readonly<RaceState>): void {
    const ctx = this.minimapCtx;
    ctx.clearRect(0, 0, MINIMAP_SIZE, MINIMAP_SIZE);

    const toMapX = (x: number) => x * this.mapScale + this.mapOffsetX;
    const toMapY = (z: number) => z * this.mapScale + this.mapOffsetZ;

    // Track ribbon sorted by elevation so upper overpass cleanly masks lower underpass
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

      // Dark outer casing stroke masks lower passages cleanly underneath Skybridge
      ctx.lineWidth = 8.5;
      ctx.strokeStyle = 'rgba(8, 12, 22, 0.94)';
      ctx.stroke();

      // Inner track fill (tinted brighter with elevation on Orbital Tube)
      ctx.lineWidth = 4.5;
      if (isOrbital) {
        const r = Math.round(28 + run.avgYNorm * 68);
        const g = Math.round(145 + run.avgYNorm * 95);
        const b = Math.round(190 + run.avgYNorm * 65);
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.95)`;
      } else {
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.72)';
      }
      ctx.stroke();
    }

    // Start/finish tick
    const start = samples[0];
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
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

    // Active Shock Mines (violet dots)
    for (const mine of state.skillWorld.mines) {
      ctx.fillStyle = '#c084fc';
      ctx.beginPath();
      ctx.arc(toMapX(mine.position.x), toMapY(mine.position.z), 2.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active Homing Orbs (cyan dots)
    for (const orb of state.skillWorld.orbs) {
      ctx.fillStyle = '#00f5ff';
      ctx.beginPath();
      ctx.arc(toMapX(orb.position.x), toMapY(orb.position.z), 3.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4 Racer dots (draw bots first, player last on top)
    const ordered = [...state.racers].sort((a) =>
      a.profile.id === state.playerId ? 1 : -1,
    );
    for (const r of ordered) {
      const mx = toMapX(r.kart.pose.position.x);
      const my = toMapY(r.kart.pose.position.z);
      const isPlayer = r.profile.id === state.playerId;

      ctx.fillStyle = hexToCss(r.profile.colorHex);
      ctx.beginPath();
      ctx.arc(mx, my, isPlayer ? 5 : 3.8, 0, Math.PI * 2);
      ctx.fill();

      if (isPlayer) {
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
    }
  }

  public update(state: Readonly<RaceState>, dt: number): void {
    const player = getPlayerEntry(state);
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
      !this.reducedMotion && state.phase === 'racing'
        ? player.kart.dashTimer > 0
          ? 'dash'
          : player.kart.boostTimer > 0
            ? player.kart.boostColorTier !== 'none'
              ? player.kart.boostColorTier
              : player.kart.onBoostPad
                ? 'pad'
                : 'blue'
            : 'none'
        : 'none';
    this.speedLinesEl.dataset.boostTier = boostTier;
    this.speedLinesEl.style.opacity =
      boostTier === 'none'
        ? '0'
        : boostTier === 'dash'
          ? '0.8'
          : boostTier === 'purple'
            ? '0.78'
            : boostTier === 'orange'
              ? '0.58'
              : boostTier === 'pad'
                ? '0.54'
                : '0.4';

    // Update rank badge only on change
    if (player.rank !== this.lastRank) {
      this.lastRank = player.rank;
      this.rankValueEl.textContent = formatOrdinal(player.rank);
      this.rankValueEl.dataset.rank = String(player.rank);
    }

    // Update lap & trigger brief lap banner
    if (player.currentLap !== this.lastLap) {
      if (this.lastLap !== -1 && player.currentLap > this.lastLap && state.phase === 'racing') {
        this.lapBannerText =
          player.currentLap === TOTAL_LAPS ? 'FINAL LAP!' : `LAP ${player.currentLap} / ${TOTAL_LAPS}`;
        this.lapBannerTimer = 1.6;
      }
      this.lastLap = player.currentLap;
      this.lapValueEl.textContent = `LAP ${Math.min(player.currentLap, TOTAL_LAPS)} / ${TOTAL_LAPS}`;
    }

    this.timeValueEl.textContent = formatRaceTime(state.raceElapsed);

    // Skill Cooldown Ring
    if (skillDef) {
      this.skillNameEl.textContent = skillDef.name;
      const cd = player.kart.skillCooldown;
      const isActive = player.kart.dashTimer > 0 || player.kart.shieldTimer > 0;
      const ready = cd <= 0;

      this.skillWidgetEl.classList.toggle('is-ready', ready && !isActive);
      this.skillWidgetEl.classList.toggle('is-active', isActive);
      this.skillRingCircleEl.style.stroke = skillDef.accentCss;

      const frac = ready ? 1 : 1 - Math.min(1, cd / skillDef.cooldownSeconds);
      const offset = RING_CIRCUMFERENCE * (1 - frac);
      this.skillRingCircleEl.style.strokeDashoffset = offset.toFixed(2);

      if (isActive) {
        const activeRem = Math.max(player.kart.dashTimer, player.kart.shieldTimer);
        this.skillCenterTextEl.textContent = `${activeRem.toFixed(1)}`;
        this.skillSubEl.textContent = player.kart.dashTimer > 0 ? 'DASHING!' : 'SHIELD ON!';
      } else if (ready) {
        this.skillCenterTextEl.textContent = 'RDY';
        this.skillSubEl.textContent = '[SHIFT / E] CAST';
      } else {
        this.skillCenterTextEl.textContent = `${cd.toFixed(1)}`;
        this.skillSubEl.textContent = 'RECHARGING';
      }
    }

    // Wrong-way warning & auto-respawn callout
    if (player.kart.wrongWayRespawnCount > this.lastRespawnCount) {
      this.pushAlert('WRONG WAY — RETURNED TO TRACK', 'warn', 1.9);
    }
    this.lastRespawnCount = player.kart.wrongWayRespawnCount;

    const showWrongWay = state.phase === 'racing' && player.kart.isWrongWay;
    this.wrongWayEl.style.display = showWrongWay ? 'block' : 'none';
    this.wrongWayEl.classList.toggle('is-reduced-motion', this.reducedMotion);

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

    // Standings mini-list
    const sorted = [...state.racers].sort((a, b) => a.rank - b.rank);
    const standingsSig = sorted
      .map((r) => `${r.profile.id}:${r.rank}:${r.currentLap}:${r.finished ? 1 : 0}`)
      .join('|');
    if (standingsSig !== this.lastStandingsSig) {
      this.lastStandingsSig = standingsSig;
      this.standingsListEl.innerHTML = sorted
        .map((r) => {
          const isYou = r.profile.id === state.playerId;
          const lapText = r.finished ? 'FIN' : `L${r.currentLap}`;
          return `
            <div class="standing-row ${isYou ? 'is-you' : ''}">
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

    // Finish overlay
    if (state.phase !== this.lastPhase) {
      this.lastPhase = state.phase;
      if (state.phase === 'finished') {
        this.resultsOverlayEl.style.display = 'flex';
        this.resultsTitleEl.textContent =
          player.rank === 1
            ? '1ST PLACE — VICTORY!'
            : `${formatOrdinal(player.rank)} PLACE`;
        this.restartBtnEl.focus();
      } else {
        this.resultsOverlayEl.style.display = 'none';
      }
    }

    if (state.phase === 'finished') {
      const resultsSig = sorted
        .map((r) => `${r.profile.id}:${r.rank}:${r.finishTime !== null ? r.finishTime.toFixed(2) : 'R'}`)
        .join('|');
      if (resultsSig !== this.lastResultsSig) {
        this.lastResultsSig = resultsSig;
        this.resultsBodyEl.innerHTML = sorted
          .map((r) => {
            const isYou = r.profile.id === state.playerId;
            const timeStr =
              r.finishTime !== null ? formatRaceTime(r.finishTime) : 'RACING...';
            const tag = isYou ? ' (YOU)' : r.isBot ? '' : ' (ONLINE)';
            return `
              <div class="result-row ${isYou ? 'is-you' : ''}">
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
    void this.netRole;
    void this.humanCount;
  }

  public dispose(): void {
    this.panelEl.remove();
    this.minimapCanvas.parentElement?.remove();
    this.netPillEl.remove();
    this.bannerEl.remove();
    this.wrongWayEl.remove();
    this.alertPillEl.remove();
    this.speedLinesEl.remove();
    this.hitFlashEl.remove();
    this.audioControlsEl.remove();
    this.resultsOverlayEl.remove();
  }
}

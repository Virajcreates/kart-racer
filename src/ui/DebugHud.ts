import type * as THREE from 'three';
import type { NetRateStats } from '../net/RoomManager.ts';
import type { KartInputFrame } from '../sim/KartSim.ts';
import { getPlayerEntry, type RaceState } from '../sim/RaceSim.ts';

export interface DebugHudSnapshot {
  readonly dt: number;
  readonly renderer: THREE.WebGLRenderer;
  readonly race: Readonly<RaceState>;
  readonly input: Readonly<KartInputFrame>;
  readonly netStats: Readonly<NetRateStats>;
}

const TIER_LABELS = ['NONE', 'BLUE (T1)', 'ORANGE (T2)', 'PURPLE (T3)'] as const;

export class DebugHud {
  private readonly root: HTMLDivElement;
  private readonly speedPill: HTMLDivElement;
  private readonly speedValueEl: HTMLElement;
  private readonly driftStatusEl: HTMLElement;

  private readonly fpsEl: HTMLElement;
  private readonly callsEl: HTMLElement;
  private readonly trisEl: HTMLElement;
  private readonly coordsEl: HTMLElement;
  private readonly speedEl: HTMLElement;
  private readonly driftEl: HTMLElement;
  private readonly boostEl: HTMLElement;
  private readonly raceEl: HTMLElement;
  private readonly skillEl: HTMLElement;
  private readonly netEl: HTMLElement;
  private readonly inputEl: HTMLElement;
  private readonly trackEl: HTMLElement;
  private readonly keyHandler: (e: KeyboardEvent) => void;

  private visible = true;
  private smoothedFps = 60;
  private accumTime = 0;
  private accumFrames = 0;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.id = 'debug-hud';
    this.root.innerHTML = `
      <div class="hud-header">
        <span>PHASE 5 DEBUG HUD</span>
        <span class="hud-hint">[F1] Toggle</span>
      </div>
      <div class="hud-row"><span>FPS</span><span id="hud-fps">--</span></div>
      <div class="hud-row"><span>Draw Calls</span><span id="hud-calls">--</span></div>
      <div class="hud-row"><span>Triangles</span><span id="hud-tris">--</span></div>
      <div class="hud-row"><span>Kart XYZ</span><span id="hud-coords">--</span></div>
      <div class="hud-row"><span>Speed</span><span id="hud-speed">--</span></div>
      <div class="hud-row"><span>Drift</span><span id="hud-drift">--</span></div>
      <div class="hud-row"><span>Boost</span><span id="hud-boost">--</span></div>
      <div class="hud-row"><span>Skill</span><span id="hud-skill">--</span></div>
      <div class="hud-row"><span>Race</span><span id="hud-race">--</span></div>
      <div class="hud-row"><span>Net</span><span id="hud-net">--</span></div>
      <div class="hud-row"><span>Input</span><span id="hud-input">--</span></div>
      <div class="hud-row"><span>Track Query</span><span id="hud-track">--</span></div>
      <div class="hud-controls">WASD: Drive &bull; Space: Drift &bull; Shift/E: Skill &bull; R: Reset</div>
    `;
    container.appendChild(this.root);

    this.speedPill = document.createElement('div');
    this.speedPill.id = 'speed-pill';
    this.speedPill.innerHTML = `
      <div class="speed-number"><span id="pill-speed">0</span> <span class="speed-unit">KM/H</span></div>
      <div class="speed-meta" id="pill-meta">READY</div>
    `;
    container.appendChild(this.speedPill);

    this.fpsEl = this.root.querySelector('#hud-fps')!;
    this.callsEl = this.root.querySelector('#hud-calls')!;
    this.trisEl = this.root.querySelector('#hud-tris')!;
    this.coordsEl = this.root.querySelector('#hud-coords')!;
    this.speedEl = this.root.querySelector('#hud-speed')!;
    this.driftEl = this.root.querySelector('#hud-drift')!;
    this.boostEl = this.root.querySelector('#hud-boost')!;
    this.raceEl = this.root.querySelector('#hud-race')!;
    this.skillEl = this.root.querySelector('#hud-skill')!;
    this.netEl = this.root.querySelector('#hud-net')!;
    this.inputEl = this.root.querySelector('#hud-input')!;
    this.trackEl = this.root.querySelector('#hud-track')!;
    this.speedValueEl = this.speedPill.querySelector('#pill-speed')!;
    this.driftStatusEl = this.speedPill.querySelector('#pill-meta')!;

    this.keyHandler = (e: KeyboardEvent) => {
      if (e.key === 'F1') {
        e.preventDefault();
        this.setVisible(!this.visible);
      }
    };
    window.addEventListener('keydown', this.keyHandler);
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public setVisible(next: boolean): void {
    this.visible = next;
    this.root.style.display = next ? 'block' : 'none';
  }

  public update(snapshot: DebugHudSnapshot): void {
    this.accumTime += snapshot.dt;
    this.accumFrames += 1;
    if (this.accumTime >= 0.25) {
      const instantFps = this.accumFrames / this.accumTime;
      this.smoothedFps = this.smoothedFps * 0.4 + instantFps * 0.6;
      this.accumTime = 0;
      this.accumFrames = 0;
    }

    const player = getPlayerEntry(snapshot.race);
    const kart = player.kart;
    const kmh = Math.round(Math.abs(kart.speed) * 3.6);
    this.speedValueEl.textContent = `${kmh}`;

    if (kart.boostTimer > 0) {
      this.driftStatusEl.textContent = `BOOST ${kart.boostTimer.toFixed(1)}s`;
      this.driftStatusEl.style.color = '#fbbf24';
    } else if (kart.isDrifting) {
      this.driftStatusEl.textContent = `DRIFT ${TIER_LABELS[kart.driftTier]}`;
      this.driftStatusEl.style.color =
        kart.driftTier === 3
          ? '#c084fc'
          : kart.driftTier === 2
            ? '#fb923c'
            : kart.driftTier === 1
              ? '#38bdf8'
              : '#e6edf3';
    } else if (kart.wallHitTimer > 0) {
      this.driftStatusEl.textContent = 'WALL SCRAPE';
      this.driftStatusEl.style.color = '#f87171';
    } else if (kart.isOffRoad) {
      this.driftStatusEl.textContent = 'OFF-ROAD';
      this.driftStatusEl.style.color = '#86efac';
    } else {
      this.driftStatusEl.textContent = 'ON TRACK';
      this.driftStatusEl.style.color = '#8b949e';
    }

    if (!this.visible) return;

    const { calls, triangles } = snapshot.renderer.info.render;
    const p = kart.pose.position;
    const q = kart.trackQuery;

    this.fpsEl.textContent = `${Math.round(this.smoothedFps)}`;
    this.callsEl.textContent = `${calls}`;
    this.trisEl.textContent = triangles.toLocaleString();
    this.coordsEl.textContent = `${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}`;
    this.speedEl.textContent = `${kart.speed.toFixed(1)} m/s (${kmh} km/h)`;
    this.driftEl.textContent = kart.isDrifting
      ? `${TIER_LABELS[kart.driftTier]} (${kart.driftCharge.toFixed(2)}s)`
      : 'NO';
    this.boostEl.textContent =
      kart.boostTimer > 0
        ? `ACTIVE (${kart.boostTimer.toFixed(2)}s, +${kart.boostBonusSpeed.toFixed(0)} m/s)`
        : 'NONE';
    this.skillEl.textContent = `CD:${kart.skillCooldown.toFixed(1)}s | Orbs:${snapshot.race.skillWorld.orbs.length} Mines:${snapshot.race.skillWorld.mines.length}`;
    this.raceEl.textContent = `${snapshot.race.phase.toUpperCase()} | P${player.rank}/4 | L${player.currentLap} | CP${player.nextCheckpoint}`;
    const ns = snapshot.netStats;
    this.netEl.textContent =
      ns.role === 'offline'
        ? 'OFFLINE (SOLO)'
        : `${ns.role.toUpperCase()} | Peers:${ns.peerCount} | TX:${ns.txPerSec}/s RX:${ns.rxPerSec}/s`;
    const { input, dt } = snapshot;
    this.inputEl.textContent = `T:${input.throttle.toFixed(1)} B:${input.brake.toFixed(1)} S:${input.steer.toFixed(2)} D:${input.drift ? '1' : '0'} K:${input.skill ? '1' : '0'} dt:${(dt * 1000).toFixed(1)}ms`;
    this.trackEl.textContent = `${snapshot.race.track.id} | t=${q.t.toFixed(3)} lat=${q.lateralOffset.toFixed(1)}m ${q.isOffRoad ? 'OFF' : 'ON'}`;
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.keyHandler);
    this.root.remove();
    this.speedPill.remove();
  }
}

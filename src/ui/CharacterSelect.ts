import type { AudioEngine } from '../audio/AudioEngine.ts';
import { RACER_ROSTER } from '../config/raceConfig.ts';
import { SKILL_BY_RACER_ID } from '../config/skills.ts';
import { TRACK_CATALOG, type TrackId } from '../config/tracks.ts';
import { getSkillIconSvg, UI_ICONS } from './icons.ts';
import {
  moveFocusInContainer,
  wireHoverSound,
  type GameScreen,
  type UiNavAction,
} from './ScreenManager.ts';

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

export interface CharacterSelectCallbacks {
  readonly onSelectTrack: (trackId: TrackId) => void;
  readonly onSelectSlot: (slotIndex: number) => void;
  readonly onStart: (slotIndex: number, trackId: TrackId) => void;
  readonly onBack: () => void;
}

export class CharacterSelect implements GameScreen {
  public readonly id = 'SOLO_SETUP' as const;

  private readonly root: HTMLDivElement;
  private readonly trackCards: HTMLButtonElement[] = [];
  private readonly cards: HTMLButtonElement[] = [];
  private readonly backBtn: HTMLButtonElement;
  private readonly startBtn: HTMLButtonElement;
  private readonly audio: AudioEngine;
  private readonly callbacks: CharacterSelectCallbacks;

  private selectedSlot = 0;
  private selectedTrackId: TrackId = 'sunset_circuit';
  private visible = false;

  constructor(
    container: HTMLElement,
    initialSlot: number,
    initialTrackId: TrackId,
    audio: AudioEngine,
    callbacks: CharacterSelectCallbacks,
  ) {
    this.selectedSlot = initialSlot;
    this.selectedTrackId = initialTrackId;
    this.audio = audio;
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.id = 'char-select';
    this.root.className = 'arcade-overlay-left';
    this.root.style.display = 'none';

    const tracksHtml = TRACK_CATALOG.map((track) => {
      return `
        <button type="button" class="gp-track-card ${track.id === this.selectedTrackId ? 'is-selected' : ''}" data-track="${track.id}" style="--track-accent:${track.accentColor}">
          <span class="gp-track-inner">
            <span class="gp-track-top">
              <span class="gp-swatch" style="background:${track.accentColor}"></span>
              <span class="gp-track-name">${track.name.toUpperCase()}</span>
              <span class="gp-track-len">${track.lengthLabel}</span>
            </span>
            <span class="gp-track-sub">${track.subtitle}</span>
          </span>
        </button>
      `;
    }).join('');

    const cardsHtml = RACER_ROSTER.map((racer, idx) => {
      const skill = SKILL_BY_RACER_ID[racer.id];
      const colorCss = hexToCss(racer.colorHex);
      return `
        <button type="button" class="gp-racer-card ${idx === this.selectedSlot ? 'is-selected' : ''}" data-slot="${idx}" style="--racer-accent:${colorCss}; --skill-accent:${skill.accentCss}">
          <span class="gp-racer-inner">
            <span class="gp-racer-top">
              <span class="gp-swatch" style="background:${colorCss}"></span>
              <span class="gp-racer-name">${racer.name.toUpperCase()}</span>
              <kbd class="gp-racer-key">${idx + 1}</kbd>
            </span>
            <span class="gp-racer-skill" style="color:${skill.accentCss}">
              <span class="gp-skill-ico">${getSkillIconSvg(skill.id, 15)}</span>
              <span>${skill.name.toUpperCase()}</span>
              <span class="gp-skill-cd">${skill.cooldownSeconds.toFixed(0)}S</span>
            </span>
            <span class="gp-racer-desc">${skill.shortDesc}</span>
          </span>
        </button>
      `;
    }).join('');

    this.root.innerHTML = `
      <div class="arcade-sheet setup-sheet">
        <header class="sheet-header">
          <div class="sheet-title-wrap">
            <div class="sheet-checker" aria-hidden="true"></div>
            <h2 class="sheet-title">SOLO GRAND PRIX</h2>
          </div>
          <button type="button" class="arcade-back-btn" id="char-back-btn">
            <span>${UI_ICONS.back} BACK <kbd>ESC</kbd></span>
          </button>
        </header>

        <div class="setup-section-label">SELECT CIRCUIT</div>
        <div class="gp-track-grid">${tracksHtml}</div>

        <div class="setup-section-label">SELECT RACER &amp; SKILL</div>
        <div class="gp-racer-grid">${cardsHtml}</div>

        <footer class="setup-footer">
          <span class="setup-hint"><kbd>1</kbd>-<kbd>4</kbd> Racer &bull; <kbd>ENTER</kbd> Launch</span>
          <button type="button" class="gp-hero-btn" id="char-start-btn">
            <span>${UI_ICONS.flag} START RACE</span>
          </button>
        </footer>
      </div>
    `;
    container.appendChild(this.root);

    this.trackCards.push(
      ...Array.from(this.root.querySelectorAll<HTMLButtonElement>('.gp-track-card')),
    );
    this.cards.push(
      ...Array.from(this.root.querySelectorAll<HTMLButtonElement>('.gp-racer-card')),
    );
    this.backBtn = this.root.querySelector('#char-back-btn')!;
    this.startBtn = this.root.querySelector('#char-start-btn')!;

    wireHoverSound(this.root, this.audio);

    for (const tCard of this.trackCards) {
      tCard.addEventListener('click', () => {
        const trackId = (tCard.dataset.track ?? 'sunset_circuit') as TrackId;
        this.audio.playUiToggle();
        this.selectTrack(trackId);
      });
    }

    for (const card of this.cards) {
      card.addEventListener('click', () => {
        const slot = Number(card.dataset.slot ?? '0');
        this.audio.playUiToggle();
        this.selectSlot(slot);
      });
      card.addEventListener('dblclick', () => {
        this.confirmStart();
      });
    }

    this.backBtn.addEventListener('click', () => {
      this.audio.playUiCancel();
      this.callbacks.onBack();
    });

    this.startBtn.addEventListener('click', () => {
      this.confirmStart();
    });
  }

  public getSelectedSlot(): number {
    return this.selectedSlot;
  }

  public getSelectedTrackId(): TrackId {
    return this.selectedTrackId;
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public setTrack(trackId: TrackId): void {
    this.selectedTrackId = trackId;
    this.trackCards.forEach((c) => {
      c.classList.toggle('is-selected', c.dataset.track === trackId);
    });
  }

  public onEnter(): void {
    this.visible = true;
    this.root.style.display = 'flex';
    this.startBtn.focus();
  }

  public onExit(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  public show(trackId?: TrackId): void {
    if (trackId) {
      this.setTrack(trackId);
    }
    this.onEnter();
  }

  public hide(): void {
    this.onExit();
  }

  public selectTrack(trackId: TrackId): void {
    this.setTrack(trackId);
    this.callbacks.onSelectTrack(trackId);
  }

  public selectSlot(slot: number): void {
    this.selectedSlot = Math.max(0, Math.min(RACER_ROSTER.length - 1, slot));
    this.cards.forEach((c, idx) => {
      c.classList.toggle('is-selected', idx === this.selectedSlot);
    });
    this.callbacks.onSelectSlot(this.selectedSlot);
  }

  private confirmStart(): void {
    this.audio.playUiConfirm();
    this.callbacks.onStart(this.selectedSlot, this.selectedTrackId);
  }

  public handleKeyDown(e: KeyboardEvent): boolean {
    if (!this.visible) return false;
    if (e.key >= '1' && e.key <= '4') {
      e.preventDefault();
      this.audio.playUiToggle();
      this.selectSlot(Number(e.key) - 1);
      return true;
    }
    return false;
  }

  public handleNavAction(action: UiNavAction): boolean {
    if (action === 'cancel') {
      this.audio.playUiCancel();
      this.callbacks.onBack();
      return true;
    }
    if (action === 'confirm') {
      this.confirmStart();
      return true;
    }
    if (action === 'up' || action === 'down' || action === 'left' || action === 'right') {
      return moveFocusInContainer(this.root, action);
    }
    return false;
  }

  public dispose(): void {
    this.root.remove();
  }
}

import type { AudioEngine } from '../audio/AudioEngine.ts';
import {
  RACER_ROSTER,
  type CharacterId,
} from '../config/raceConfig.ts';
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
  readonly onSelectCharacter: (characterId: CharacterId) => void;
  readonly onStart: (characterId: CharacterId, trackId: TrackId) => void;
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

  private selectedCharacter: CharacterId = 'apex';
  private selectedTrackId: TrackId = 'sunset_circuit';
  private visible = false;

  constructor(
    container: HTMLElement,
    initialCharacter: CharacterId,
    initialTrackId: TrackId,
    audio: AudioEngine,
    callbacks: CharacterSelectCallbacks,
  ) {
    this.selectedCharacter = initialCharacter;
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
        <button type="button" class="gp-racer-card ${racer.characterId === this.selectedCharacter ? 'is-selected' : ''}" data-char="${racer.characterId}" style="--racer-accent:${colorCss}; --skill-accent:${skill.accentCss}">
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
            <span>${UI_ICONS.back} BACK <kbd class="hint-desktop">ESC</kbd></span>
          </button>
        </header>

        <div class="setup-scroll">
          <div class="setup-section-label">SELECT CIRCUIT</div>
          <div class="gp-track-grid">${tracksHtml}</div>

          <div class="setup-section-label">SELECT RACER &amp; SKILL (5-KART GRAND PRIX)</div>
          <div class="gp-racer-grid">${cardsHtml}</div>
        </div>

        <footer class="setup-footer">
          <span class="setup-hint hint-desktop"><kbd>1</kbd>-<kbd>5</kbd> Racer &bull; <kbd>ENTER</kbd> Launch</span>
          <span class="setup-hint hint-touch">Tap Circuit &amp; Racer &bull; Start Race</span>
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
        const cid = (card.dataset.char ?? 'apex') as CharacterId;
        this.audio.playUiToggle();
        this.selectCharacter(cid);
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

  public getSelectedCharacter(): CharacterId {
    return this.selectedCharacter;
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

  public selectCharacter(characterId: CharacterId): void {
    this.selectedCharacter = characterId;
    this.cards.forEach((c) => {
      c.classList.toggle('is-selected', c.dataset.char === characterId);
    });
    this.callbacks.onSelectCharacter(characterId);
  }

  private confirmStart(): void {
    this.audio.playUiConfirm();
    this.callbacks.onStart(this.selectedCharacter, this.selectedTrackId);
  }

  public handleKeyDown(e: KeyboardEvent): boolean {
    if (!this.visible) return false;
    if (e.key >= '1' && e.key <= '5') {
      const profile = RACER_ROSTER[Number(e.key) - 1];
      if (!profile) return false;
      e.preventDefault();
      this.audio.playUiToggle();
      this.selectCharacter(profile.characterId);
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

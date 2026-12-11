import type { AudioEngine } from '../audio/AudioEngine.ts';
import { UI_ICONS } from './icons.ts';
import {
  moveFocusInContainer,
  wireHoverSound,
  type GameScreen,
  type UiNavAction,
} from './ScreenManager.ts';

export interface TitleScreenCallbacks {
  readonly onPlayGame: () => void;
  readonly onChampionship: () => void;
  readonly onMultiplayer: () => void;
  readonly onHowToPlay: () => void;
  readonly onSettings: () => void;
}

export class TitleScreen implements GameScreen {
  public readonly id = 'TITLE' as const;

  private readonly root: HTMLDivElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly champBtn: HTMLButtonElement;
  private readonly multiBtn: HTMLButtonElement;
  private readonly manualBtn: HTMLButtonElement;
  private readonly settingsBtn: HTMLButtonElement;
  private readonly noticeEl: HTMLDivElement;
  private readonly audioHintEl: HTMLDivElement;
  private readonly audio: AudioEngine;
  private readonly callbacks: TitleScreenCallbacks;
  private lastFocusedBtn: HTMLButtonElement;
  private unsubUnlock: (() => void) | null = null;
  private noticeTimeout = 0;

  constructor(
    container: HTMLElement,
    audio: AudioEngine,
    callbacks: TitleScreenCallbacks,
  ) {
    this.audio = audio;
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.id = 'title-screen';
    this.root.className = 'arcade-screen-left';
    this.root.style.display = 'none';

    this.root.innerHTML = `
      <div class="title-rail">
        <header class="title-emblem">
          <div class="emblem-checker-strip" aria-hidden="true"></div>
          <div class="emblem-stripe" aria-hidden="true"></div>
          <h1 class="emblem-logo">
            <span class="emblem-word-top">TURBO KART</span>
            <span class="emblem-word-bot">ARENA</span>
          </h1>
          <div class="emblem-tag">ARCADE GRAND PRIX &bull; 4-PLAYER P2P</div>
        </header>

        <div class="title-notice-banner" id="title-notice-banner" style="display:none" role="status"></div>

        <nav class="title-menu" aria-label="Main Menu">
          <button type="button" class="arcade-rail-btn is-primary" id="title-btn-play">
            <span class="rail-inner">
              <span class="rail-icon">${UI_ICONS.play}</span>
              <span class="rail-copy">
                <span class="rail-label">PLAY GAME</span>
                <span class="rail-hint">QUICK SOLO RACE VS AI</span>
              </span>
            </span>
          </button>

          <button type="button" class="arcade-rail-btn is-champ" id="title-btn-champ">
            <span class="rail-inner">
              <span class="rail-icon">${UI_ICONS.trophy}</span>
              <span class="rail-copy">
                <span class="rail-label">F1 CHAMPIONSHIP</span>
                <span class="rail-hint">5-ROUND SEASON &bull; COMBAT / PURE GP</span>
              </span>
            </span>
          </button>

          <button type="button" class="arcade-rail-btn is-cyan" id="title-btn-multi">
            <span class="rail-inner">
              <span class="rail-icon">${UI_ICONS.multiplayer}</span>
              <span class="rail-copy">
                <span class="rail-label">MULTIPLAYER</span>
                <span class="rail-hint">CREATE OR JOIN P2P ROOM</span>
              </span>
            </span>
          </button>

          <button type="button" class="arcade-rail-btn" id="title-btn-manual">
            <span class="rail-inner">
              <span class="rail-icon">${UI_ICONS.manual}</span>
              <span class="rail-copy">
                <span class="rail-label">HOW TO PLAY</span>
                <span class="rail-hint">DRIFT TIERS &amp; SKILLS</span>
              </span>
            </span>
          </button>

          <button type="button" class="arcade-rail-btn" id="title-btn-settings">
            <span class="rail-inner">
              <span class="rail-icon">${UI_ICONS.settings}</span>
              <span class="rail-copy">
                <span class="rail-label">SETTINGS</span>
                <span class="rail-hint">AUDIO, GRAPHICS &amp; MOTION</span>
              </span>
            </span>
          </button>
        </nav>

        <footer class="title-footer">
          <span class="version-badge"><span>V3.0 GRAND PRIX</span></span>
          <div class="audio-unlock-pill" id="title-audio-hint">
            <span class="audio-hint-dot" aria-hidden="true"></span>
            <span>PRESS ANY KEY / CLICK TO ENABLE SFX</span>
          </div>
        </footer>
      </div>
    `;

    container.appendChild(this.root);

    this.playBtn = this.root.querySelector('#title-btn-play')!;
    this.champBtn = this.root.querySelector('#title-btn-champ')!;
    this.multiBtn = this.root.querySelector('#title-btn-multi')!;
    this.manualBtn = this.root.querySelector('#title-btn-manual')!;
    this.settingsBtn = this.root.querySelector('#title-btn-settings')!;
    this.noticeEl = this.root.querySelector('#title-notice-banner')!;
    this.audioHintEl = this.root.querySelector('#title-audio-hint')!;
    this.lastFocusedBtn = this.playBtn;

    wireHoverSound(this.root, this.audio);

    this.playBtn.addEventListener('click', () => {
      this.lastFocusedBtn = this.playBtn;
      this.audio.playUiConfirm();
      this.callbacks.onPlayGame();
    });

    this.champBtn.addEventListener('click', () => {
      this.lastFocusedBtn = this.champBtn;
      this.audio.playUiConfirm();
      this.callbacks.onChampionship();
    });

    this.multiBtn.addEventListener('click', () => {
      this.lastFocusedBtn = this.multiBtn;
      this.audio.playUiConfirm();
      this.callbacks.onMultiplayer();
    });

    this.manualBtn.addEventListener('click', () => {
      this.lastFocusedBtn = this.manualBtn;
      this.audio.playUiConfirm();
      this.callbacks.onHowToPlay();
    });

    this.settingsBtn.addEventListener('click', () => {
      this.lastFocusedBtn = this.settingsBtn;
      this.audio.playUiConfirm();
      this.callbacks.onSettings();
    });

    this.unsubUnlock = this.audio.subscribeUnlock((unlocked) => {
      this.audioHintEl.style.display = unlocked ? 'none' : 'inline-flex';
    });
  }

  public onEnter(): void {
    this.root.style.display = 'flex';
    this.playBtn.focus();
  }

  public onResume(): void {
    this.root.style.display = 'flex';
    this.lastFocusedBtn.focus();
  }

  public onSuspend(): void {
    this.root.style.display = 'none';
  }

  public onExit(): void {
    this.root.style.display = 'none';
  }

  public handleNavAction(action: UiNavAction): boolean {
    if (action === 'up' || action === 'down' || action === 'left' || action === 'right') {
      return moveFocusInContainer(this.root, action);
    }
    if (action === 'confirm') {
      this.lastFocusedBtn.click();
      return true;
    }
    return false;
  }

  public showNotice(msg: string, durationSec = 6.0): void {
    window.clearTimeout(this.noticeTimeout);
    this.noticeEl.textContent = msg;
    this.noticeEl.style.display = 'flex';
    if (durationSec > 0) {
      this.noticeTimeout = window.setTimeout(() => {
        this.clearNotice();
      }, durationSec * 1000);
    }
  }

  public clearNotice(): void {
    window.clearTimeout(this.noticeTimeout);
    this.noticeEl.style.display = 'none';
  }

  public dispose(): void {
    window.clearTimeout(this.noticeTimeout);
    this.unsubUnlock?.();
    this.root.remove();
  }
}

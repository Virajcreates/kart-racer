import type { AudioEngine } from '../audio/AudioEngine.ts';
import type { NetRole } from '../net/Protocol.ts';
import { UI_ICONS } from './icons.ts';
import {
  moveFocusInContainer,
  wireHoverSound,
  type GameScreen,
  type UiNavAction,
} from './ScreenManager.ts';

export interface PauseMenuCallbacks {
  readonly onResume: () => void;
  readonly onRestartSolo: () => void;
  readonly onOpenSettings: () => void;
  readonly onChangeSetupSolo: () => void;
  readonly onExitToTitle: () => void;
  readonly onLeaveOnlineRoom: () => void;
}

export class PauseMenu implements GameScreen {
  public readonly id = 'PAUSE' as const;

  private readonly root: HTMLDivElement;
  private readonly statusBannerEl: HTMLDivElement;
  private readonly resumeBtn: HTMLButtonElement;
  private readonly restartBtn: HTMLButtonElement;
  private readonly settingsBtn: HTMLButtonElement;
  private readonly changeSetupBtn: HTMLButtonElement;
  private readonly exitBtn: HTMLButtonElement;
  private readonly leaveRoomBtn: HTMLButtonElement;

  private readonly audio: AudioEngine;
  private readonly callbacks: PauseMenuCallbacks;
  private netRole: NetRole = 'offline';
  private tournamentMode = false;

  constructor(
    container: HTMLElement,
    audio: AudioEngine,
    callbacks: PauseMenuCallbacks,
  ) {
    this.audio = audio;
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.id = 'pause-screen';
    this.root.className = 'arcade-overlay-left';
    this.root.style.display = 'none';

    this.root.innerHTML = `
      <div class="arcade-sheet pause-sheet">
        <header class="sheet-header">
          <div class="sheet-title-wrap">
            <div class="sheet-checker" aria-hidden="true"></div>
            <h2 class="sheet-title">${UI_ICONS.pause} RACE PAUSED</h2>
          </div>
          <span class="pause-esc-hint hint-desktop"><kbd>ESC</kbd> RESUME</span>
        </header>

        <div class="pause-status-pill" id="pause-status-pill">SOLO SIMULATION PAUSED</div>

        <nav class="pause-menu-list" aria-label="Pause Menu">
          <button type="button" class="arcade-rail-btn is-primary" id="pause-btn-resume">
            <span class="rail-inner"><span class="rail-label">RESUME RACE</span></span>
          </button>
          <button type="button" class="arcade-rail-btn" id="pause-btn-restart">
            <span class="rail-inner"><span class="rail-label">RESTART RACE</span></span>
          </button>
          <button type="button" class="arcade-rail-btn" id="pause-btn-settings">
            <span class="rail-inner"><span class="rail-label">SETTINGS</span></span>
          </button>
          <button type="button" class="arcade-rail-btn" id="pause-btn-setup">
            <span class="rail-inner"><span class="rail-label">CHANGE TRACK / RACER</span></span>
          </button>
          <button type="button" class="arcade-rail-btn is-danger" id="pause-btn-exit">
            <span class="rail-inner"><span class="rail-label">EXIT TO TITLE</span></span>
          </button>
          <button type="button" class="arcade-rail-btn is-danger" id="pause-btn-leave-online" style="display:none">
            <span class="rail-inner"><span class="rail-label">LEAVE ONLINE ROOM</span></span>
          </button>
        </nav>
      </div>
    `;

    container.appendChild(this.root);

    this.statusBannerEl = this.root.querySelector('#pause-status-pill')!;
    this.resumeBtn = this.root.querySelector('#pause-btn-resume')!;
    this.restartBtn = this.root.querySelector('#pause-btn-restart')!;
    this.settingsBtn = this.root.querySelector('#pause-btn-settings')!;
    this.changeSetupBtn = this.root.querySelector('#pause-btn-setup')!;
    this.exitBtn = this.root.querySelector('#pause-btn-exit')!;
    this.leaveRoomBtn = this.root.querySelector('#pause-btn-leave-online')!;

    wireHoverSound(this.root, this.audio);

    this.resumeBtn.addEventListener('click', () => {
      this.audio.playUiConfirm();
      this.callbacks.onResume();
    });
    this.restartBtn.addEventListener('click', () => {
      this.audio.playUiConfirm();
      this.callbacks.onRestartSolo();
    });
    this.settingsBtn.addEventListener('click', () => {
      this.audio.playUiConfirm();
      this.callbacks.onOpenSettings();
    });
    this.changeSetupBtn.addEventListener('click', () => {
      this.audio.playUiCancel();
      this.callbacks.onChangeSetupSolo();
    });
    this.exitBtn.addEventListener('click', () => {
      this.audio.playUiCancel();
      this.callbacks.onExitToTitle();
    });
    this.leaveRoomBtn.addEventListener('click', () => {
      this.audio.playUiCancel();
      this.callbacks.onLeaveOnlineRoom();
    });
  }

  public setNetRole(role: NetRole, isTournament = false): void {
    this.netRole = role;
    this.tournamentMode = isTournament;
    const isOnline = role !== 'offline';
    const isOfflineTournament = isTournament && role === 'offline';
    this.restartBtn.style.display = isOnline ? 'none' : 'flex';
    this.changeSetupBtn.style.display = isOnline || isOfflineTournament ? 'none' : 'flex';
    this.exitBtn.style.display = isOnline ? 'none' : 'flex';
    this.leaveRoomBtn.style.display = isOnline ? 'flex' : 'none';

    const restartLabel = this.restartBtn.querySelector('.rail-label');
    if (restartLabel) {
      restartLabel.textContent = isOfflineTournament ? 'RETRY ROUND' : 'RESTART RACE';
    }

    if (isOnline) {
      this.statusBannerEl.textContent = isTournament
        ? 'ONLINE F1 CHAMPIONSHIP LIVE — NETWORK SYNC ACTIVE'
        : 'ONLINE MATCH LIVE — NETWORK SYNC ACTIVE';
      this.statusBannerEl.classList.add('is-live');
    } else if (isOfflineTournament) {
      this.statusBannerEl.textContent = 'GRAND PRIX PAUSED';
      this.statusBannerEl.classList.remove('is-live');
    } else {
      this.statusBannerEl.textContent = 'SOLO SIMULATION PAUSED';
      this.statusBannerEl.classList.remove('is-live');
    }
  }

  public onEnter(): void {
    this.setNetRole(this.netRole, this.tournamentMode);
    this.root.style.display = 'flex';
    this.resumeBtn.focus();
  }

  public onResume(): void {
    this.setNetRole(this.netRole, this.tournamentMode);
    this.root.style.display = 'flex';
    this.resumeBtn.focus();
  }

  public onSuspend(): void {
    this.root.style.display = 'none';
  }

  public onExit(): void {
    this.root.style.display = 'none';
  }

  public handleNavAction(action: UiNavAction): boolean {
    if (action === 'cancel') {
      this.audio.playUiConfirm();
      this.callbacks.onResume();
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

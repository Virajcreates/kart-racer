import type { AudioEngine } from '../audio/AudioEngine.ts';
import type {
  ResolutionScaleCap,
  SettingsStore,
  UserSettings,
} from '../config/settings.ts';
import { UI_ICONS } from './icons.ts';
import {
  moveFocusInContainer,
  wireHoverSound,
  type GameScreen,
  type UiNavAction,
} from './ScreenManager.ts';

export class SettingsModal implements GameScreen {
  public readonly id = 'SETTINGS' as const;

  private readonly root: HTMLDivElement;
  private readonly backBtn: HTMLButtonElement;
  private readonly masterSlider: HTMLInputElement;
  private readonly masterValEl: HTMLElement;
  private readonly engineSlider: HTMLInputElement;
  private readonly engineValEl: HTMLElement;
  private readonly sfxSlider: HTMLInputElement;
  private readonly sfxValEl: HTMLElement;
  private readonly muteBtn: HTMLButtonElement;

  private readonly reducedMotionBtn: HTMLButtonElement;
  private readonly shakeSlider: HTMLInputElement;
  private readonly shakeValEl: HTMLElement;
  private readonly callsignInput: HTMLInputElement;

  private readonly resButtons: HTMLButtonElement[];
  private readonly shadowsBtn: HTMLButtonElement;

  private readonly store: SettingsStore;
  private readonly audio: AudioEngine;
  private readonly onClose: () => void;
  private unsubStore: (() => void) | null = null;

  constructor(
    container: HTMLElement,
    store: SettingsStore,
    audio: AudioEngine,
    onClose: () => void,
  ) {
    this.store = store;
    this.audio = audio;
    this.onClose = onClose;

    this.root = document.createElement('div');
    this.root.id = 'settings-screen';
    this.root.className = 'arcade-overlay-left';
    this.root.style.display = 'none';

    this.root.innerHTML = `
      <div class="arcade-sheet settings-sheet">
        <header class="sheet-header">
          <div class="sheet-title-wrap">
            <div class="sheet-checker" aria-hidden="true"></div>
            <h2 class="sheet-title">SETTINGS</h2>
          </div>
          <button type="button" class="arcade-back-btn" id="settings-back-btn">
            <span>${UI_ICONS.back} BACK <kbd class="hint-desktop">ESC</kbd></span>
          </button>
        </header>

        <div class="settings-scroll">
          <section class="settings-group">
            <h3 class="settings-group-title">AUDIO MIX</h3>
            <div class="settings-row">
              <label class="settings-label" for="set-master">MASTER VOLUME</label>
              <div class="settings-slider-wrap">
                <input id="set-master" class="arcade-slider" type="range" min="0" max="100" step="5" />
                <span class="settings-val" id="set-master-val">75%</span>
              </div>
            </div>
            <div class="settings-row">
              <label class="settings-label" for="set-engine">ENGINE SYNTH</label>
              <div class="settings-slider-wrap">
                <input id="set-engine" class="arcade-slider" type="range" min="0" max="100" step="5" />
                <span class="settings-val" id="set-engine-val">70%</span>
              </div>
            </div>
            <div class="settings-row">
              <label class="settings-label" for="set-sfx">SFX &amp; UI TICKS</label>
              <div class="settings-slider-wrap">
                <input id="set-sfx" class="arcade-slider" type="range" min="0" max="100" step="5" />
                <span class="settings-val" id="set-sfx-val">85%</span>
              </div>
            </div>
            <div class="settings-row">
              <span class="settings-label">MASTER MUTE <kbd>M</kbd></span>
              <button type="button" class="arcade-toggle-btn" id="set-mute-btn">SFX ON</button>
            </div>
          </section>

          <section class="settings-group">
            <h3 class="settings-group-title">GAMEPLAY &amp; ACCESSIBILITY</h3>
            <div class="settings-row">
              <span class="settings-label">REDUCED MOTION</span>
              <button type="button" class="arcade-toggle-btn" id="set-motion-btn">OFF</button>
            </div>
            <div class="settings-row">
              <label class="settings-label" for="set-shake">CAMERA SHAKE</label>
              <div class="settings-slider-wrap">
                <input id="set-shake" class="arcade-slider" type="range" min="0" max="100" step="5" />
                <span class="settings-val" id="set-shake-val">100%</span>
              </div>
            </div>
            <div class="settings-row">
              <label class="settings-label" for="set-callsign">DEFAULT CALLSIGN</label>
              <input id="set-callsign" class="arcade-text-input" type="text" maxlength="16" placeholder="Racer" />
            </div>
          </section>

          <section class="settings-group">
            <h3 class="settings-group-title">GRAPHICS (4GB VRAM GUARDRAIL)</h3>
            <div class="settings-row settings-row-stack">
              <span class="settings-label">RESOLUTION SCALE</span>
              <div class="arcade-seg-group" role="group" aria-label="Resolution Scale">
                <button type="button" class="arcade-seg-btn" data-res="1"><span>LOW 1.0X</span></button>
                <button type="button" class="arcade-seg-btn" data-res="1.25"><span>BALANCED 1.25X</span></button>
                <button type="button" class="arcade-seg-btn" data-res="1.5"><span>CRISP 1.5X</span></button>
              </div>
            </div>
            <div class="settings-row">
              <span class="settings-label">DYNAMIC SHADOWS</span>
              <button type="button" class="arcade-toggle-btn" id="set-shadows-btn">ON</button>
            </div>
          </section>

          <section class="settings-group">
            <h3 class="settings-group-title">CONTROLS OVERVIEW</h3>
            <div class="controls-mini-grid controls-desktop">
              <div><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> / <kbd>ARROWS</kbd> &mdash; Drive &amp; Steer</div>
              <div><kbd>SPACE</kbd> / <kbd>RB</kbd> &mdash; Hop &amp; 3-Tier Drift</div>
              <div><kbd>SHIFT</kbd> / <kbd>E</kbd> / <kbd>X</kbd> &mdash; Character Skill</div>
              <div><kbd>ESC</kbd> / <kbd>P</kbd> / <kbd>START</kbd> &mdash; Pause Menu</div>
              <div><kbd>M</kbd> &mdash; Quick Mute &bull; <kbd>R</kbd> &mdash; Quick Restart</div>
            </div>
            <div class="controls-mini-grid controls-touch">
              <div><strong>Auto-Gas</strong> &mdash; Tap Brake Pad to slow or reverse</div>
              <div><strong>◀ / ▶ Pads</strong> &mdash; Multi-touch steering</div>
              <div><strong>DRIFT Pad</strong> &mdash; Hold to charge 3-Tier Mini-Turbo</div>
              <div><strong>SKILL Pad</strong> &mdash; Tap to trigger racer ability</div>
            </div>
          </section>
        </div>
      </div>
    `;

    container.appendChild(this.root);

    this.backBtn = this.root.querySelector('#settings-back-btn')!;
    this.masterSlider = this.root.querySelector('#set-master')!;
    this.masterValEl = this.root.querySelector('#set-master-val')!;
    this.engineSlider = this.root.querySelector('#set-engine')!;
    this.engineValEl = this.root.querySelector('#set-engine-val')!;
    this.sfxSlider = this.root.querySelector('#set-sfx')!;
    this.sfxValEl = this.root.querySelector('#set-sfx-val')!;
    this.muteBtn = this.root.querySelector('#set-mute-btn')!;

    this.reducedMotionBtn = this.root.querySelector('#set-motion-btn')!;
    this.shakeSlider = this.root.querySelector('#set-shake')!;
    this.shakeValEl = this.root.querySelector('#set-shake-val')!;
    this.callsignInput = this.root.querySelector('#set-callsign')!;

    this.resButtons = Array.from(this.root.querySelectorAll<HTMLButtonElement>('.arcade-seg-btn'));
    this.shadowsBtn = this.root.querySelector('#set-shadows-btn')!;

    wireHoverSound(this.root, this.audio);

    this.backBtn.addEventListener('click', () => {
      this.audio.playUiCancel();
      this.onClose();
    });

    this.masterSlider.addEventListener('input', () => {
      const v = Number(this.masterSlider.value) / 100;
      this.store.update({ masterVolume: v, muted: v <= 0 ? true : false });
    });

    this.engineSlider.addEventListener('input', () => {
      const v = Number(this.engineSlider.value) / 100;
      this.store.update({ engineVolume: v });
    });

    this.sfxSlider.addEventListener('input', () => {
      const v = Number(this.sfxSlider.value) / 100;
      this.store.update({ sfxVolume: v });
    });

    this.muteBtn.addEventListener('click', () => {
      const cur = this.store.get();
      this.store.update({ muted: !cur.muted });
      this.audio.playUiToggle();
    });

    this.reducedMotionBtn.addEventListener('click', () => {
      const cur = this.store.get();
      this.store.update({ reducedMotion: !cur.reducedMotion });
      this.audio.playUiToggle();
    });

    this.shakeSlider.addEventListener('input', () => {
      const v = Number(this.shakeSlider.value) / 100;
      this.store.update({ cameraShake: v });
    });

    this.callsignInput.addEventListener('change', () => {
      this.store.update({ playerName: this.callsignInput.value });
    });

    for (const btn of this.resButtons) {
      btn.addEventListener('click', () => {
        const cap = Number(btn.dataset.res ?? '1.25') as ResolutionScaleCap;
        this.store.update({ resolutionScale: cap });
        this.audio.playUiToggle();
      });
    }

    this.shadowsBtn.addEventListener('click', () => {
      const cur = this.store.get();
      this.store.update({ shadowsEnabled: !cur.shadowsEnabled });
      this.audio.playUiToggle();
    });

    this.unsubStore = this.store.subscribe((s) => {
      this.syncFromSettings(s);
    });
  }

  private syncFromSettings(s: UserSettings): void {
    this.masterSlider.value = String(Math.round(s.masterVolume * 100));
    this.masterValEl.textContent = `${Math.round(s.masterVolume * 100)}%`;

    this.engineSlider.value = String(Math.round(s.engineVolume * 100));
    this.engineValEl.textContent = `${Math.round(s.engineVolume * 100)}%`;

    this.sfxSlider.value = String(Math.round(s.sfxVolume * 100));
    this.sfxValEl.textContent = `${Math.round(s.sfxVolume * 100)}%`;

    this.muteBtn.textContent = s.muted ? 'MUTED' : 'ACTIVE';
    this.muteBtn.classList.toggle('is-warn', s.muted);
    this.muteBtn.classList.toggle('is-on', !s.muted);

    this.reducedMotionBtn.textContent = s.reducedMotion ? 'ON (REDUCED)' : 'OFF (FULL)';
    this.reducedMotionBtn.classList.toggle('is-on', s.reducedMotion);

    this.shakeSlider.value = String(Math.round(s.cameraShake * 100));
    this.shakeValEl.textContent = `${Math.round(s.cameraShake * 100)}%`;

    if (document.activeElement !== this.callsignInput) {
      this.callsignInput.value = s.playerName;
    }

    for (const btn of this.resButtons) {
      const cap = Number(btn.dataset.res);
      btn.classList.toggle('is-selected', Math.abs(cap - s.resolutionScale) < 0.01);
    }

    this.shadowsBtn.textContent = s.shadowsEnabled ? 'ON (1024PX)' : 'OFF (FAST)';
    this.shadowsBtn.classList.toggle('is-on', s.shadowsEnabled);
  }

  public onEnter(): void {
    this.syncFromSettings(this.store.get());
    this.root.style.display = 'flex';
    this.backBtn.focus();
  }

  public onResume(): void {
    this.syncFromSettings(this.store.get());
    this.root.style.display = 'flex';
    this.backBtn.focus();
  }

  public onExit(): void {
    this.root.style.display = 'none';
  }

  public handleNavAction(action: UiNavAction): boolean {
    if (action === 'cancel') {
      this.audio.playUiCancel();
      this.onClose();
      return true;
    }
    if (action === 'up' || action === 'down' || action === 'left' || action === 'right') {
      return moveFocusInContainer(this.root, action);
    }
    return false;
  }

  public dispose(): void {
    this.unsubStore?.();
    this.root.remove();
  }
}

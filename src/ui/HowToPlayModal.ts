import type { AudioEngine } from '../audio/AudioEngine.ts';
import { RACER_ROSTER } from '../config/raceConfig.ts';
import { SKILL_BY_RACER_ID } from '../config/skills.ts';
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

export class HowToPlayModal implements GameScreen {
  public readonly id = 'HOW_TO_PLAY' as const;

  private readonly root: HTMLDivElement;
  private readonly backBtn: HTMLButtonElement;
  private readonly audio: AudioEngine;
  private readonly onClose: () => void;

  constructor(
    container: HTMLElement,
    audio: AudioEngine,
    onClose: () => void,
  ) {
    this.audio = audio;
    this.onClose = onClose;

    this.root = document.createElement('div');
    this.root.id = 'how-to-play-screen';
    this.root.className = 'arcade-overlay-left';
    this.root.style.display = 'none';

    const skillsHtml = RACER_ROSTER.map((racer) => {
      const skill = SKILL_BY_RACER_ID[racer.id];
      const racerColor = hexToCss(racer.colorHex);
      return `
        <div class="manual-skill-row" style="--racer-accent: ${racerColor}; --skill-accent: ${skill.accentCss}">
          <div class="manual-skill-badge" style="color:${skill.accentCss}; border-color:${skill.accentCss}">
            ${getSkillIconSvg(skill.id, 20)}
          </div>
          <div class="manual-skill-body">
            <div class="manual-skill-head">
              <span class="manual-racer-tag" style="background:${racerColor}">${racer.name.toUpperCase()}</span>
              <span class="manual-skill-name">${skill.name.toUpperCase()}</span>
              <span class="manual-skill-cd">${skill.cooldownSeconds.toFixed(0)}S CD</span>
            </div>
            <div class="manual-skill-desc">${skill.shortDesc}</div>
          </div>
        </div>
      `;
    }).join('');

    this.root.innerHTML = `
      <div class="arcade-sheet manual-sheet">
        <header class="sheet-header">
          <div class="sheet-title-wrap">
            <div class="sheet-checker" aria-hidden="true"></div>
            <h2 class="sheet-title">HOW TO PLAY</h2>
          </div>
          <button type="button" class="arcade-back-btn" id="manual-back-btn">
            <span>${UI_ICONS.back} BACK <kbd class="hint-desktop">ESC</kbd></span>
          </button>
        </header>

        <div class="manual-scroll">
          <section class="manual-section">
            <h3 class="manual-heading">CONTROLS</h3>
            <div class="controls-legend-grid controls-desktop">
              <div class="control-bind"><span class="bind-action">DRIVE / BRAKE</span><span class="bind-keys"><kbd>W</kbd><kbd>S</kbd> or <kbd>&uarr;</kbd><kbd>&darr;</kbd> <span class="bind-pad">RT / LT</span></span></div>
              <div class="control-bind"><span class="bind-action">STEER</span><span class="bind-keys"><kbd>A</kbd><kbd>D</kbd> or <kbd>&larr;</kbd><kbd>&rarr;</kbd> <span class="bind-pad">L-STICK</span></span></div>
              <div class="control-bind"><span class="bind-action">HOP &amp; DRIFT</span><span class="bind-keys"><kbd>SPACE</kbd> <span class="bind-pad">RB</span></span></div>
              <div class="control-bind"><span class="bind-action">ACTIVE SKILL</span><span class="bind-keys"><kbd>SHIFT</kbd> / <kbd>E</kbd> <span class="bind-pad">X / Y / LB</span></span></div>
              <div class="control-bind"><span class="bind-action">PAUSE MENU</span><span class="bind-keys"><kbd>ESC</kbd> / <kbd>P</kbd> <span class="bind-pad">START</span></span></div>
              <div class="control-bind"><span class="bind-action">QUICK MUTE</span><span class="bind-keys"><kbd>M</kbd></span></div>
            </div>
            <div class="controls-legend-grid controls-touch">
              <div class="control-bind"><span class="bind-action">GAS / BRAKE</span><span class="bind-keys">AUTO-GAS &bull; BRAKE PAD</span></div>
              <div class="control-bind"><span class="bind-action">STEER</span><span class="bind-keys">LEFT &amp; RIGHT PADS</span></div>
              <div class="control-bind"><span class="bind-action">HOP &amp; DRIFT</span><span class="bind-keys">HOLD DRIFT PAD</span></div>
              <div class="control-bind"><span class="bind-action">ACTIVE SKILL</span><span class="bind-keys">TAP SKILL PAD</span></div>
            </div>
          </section>

          <section class="manual-section">
            <h3 class="manual-heading">3-TIER DRIFT MINI-TURBO</h3>
            <p class="manual-lead"><span class="hint-desktop">Tap <kbd>SPACE</kbd> while turning into a corner</span><span class="hint-touch">Hold <strong>DRIFT</strong> while steering into a corner</span> to hop and lock a power-slide. Hold the slide to charge sparks, then release for a burst of speed:</p>
            <div class="drift-tiers-bar">
              <div class="drift-tier-chip is-t1">
                <span class="tier-pip"></span>
                <span class="tier-name">BLUE SPARK</span>
                <span class="tier-time">0.55s &bull; +8 m/s</span>
              </div>
              <div class="drift-tier-chip is-t2">
                <span class="tier-pip"></span>
                <span class="tier-name">ORANGE FLAME</span>
                <span class="tier-time">1.25s &bull; +13 m/s</span>
              </div>
              <div class="drift-tier-chip is-t3">
                <span class="tier-pip"></span>
                <span class="tier-name">PURPLE PLASMA</span>
                <span class="tier-time">2.05s &bull; +18 m/s</span>
              </div>
            </div>
          </section>

          <section class="manual-section">
            <h3 class="manual-heading">RACER SKILLS &amp; ENERGY PADS</h3>
            <p class="manual-lead">Drive over glowing violet <strong>Energy Pads</strong> on the track to shave 3.0s off your active skill cooldown.</p>
            <div class="manual-skills-list">${skillsHtml}</div>
          </section>
        </div>
      </div>
    `;

    container.appendChild(this.root);
    this.backBtn = this.root.querySelector('#manual-back-btn')!;
    wireHoverSound(this.root, this.audio);

    this.backBtn.addEventListener('click', () => {
      this.audio.playUiCancel();
      this.onClose();
    });
  }

  public onEnter(): void {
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
    this.root.remove();
  }
}

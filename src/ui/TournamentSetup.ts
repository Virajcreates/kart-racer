import type { AudioEngine } from '../audio/AudioEngine.ts';
import {
  RACER_ROSTER,
  type CharacterId,
} from '../config/raceConfig.ts';
import { SKILL_BY_RACER_ID } from '../config/skills.ts';
import { TRACKS_BY_ID } from '../config/tracks.ts';
import {
  TOURNAMENT_CALENDAR,
  type TournamentRuleset,
} from '../sim/TournamentSim.ts';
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

export interface TournamentSetupCallbacks {
  readonly onSelectCharacter: (characterId: CharacterId) => void;
  readonly onStartChampionship: (
    characterId: CharacterId,
    ruleset: TournamentRuleset,
  ) => void;
  readonly onBack: () => void;
}

export class TournamentSetup implements GameScreen {
  public readonly id = 'TOURNAMENT_SETUP' as const;

  private readonly root: HTMLDivElement;
  private readonly rulesetBtns: HTMLButtonElement[] = [];
  private readonly cards: HTMLButtonElement[] = [];
  private readonly backBtn: HTMLButtonElement;
  private readonly startBtn: HTMLButtonElement;
  private readonly audio: AudioEngine;
  private readonly callbacks: TournamentSetupCallbacks;

  private selectedCharacter: CharacterId = 'apex';
  private selectedRuleset: TournamentRuleset = 'skills';
  private visible = false;

  constructor(
    container: HTMLElement,
    initialCharacter: CharacterId,
    audio: AudioEngine,
    callbacks: TournamentSetupCallbacks,
  ) {
    this.selectedCharacter = initialCharacter;
    this.audio = audio;
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.id = 'tournament-setup';
    this.root.className = 'arcade-overlay-left';
    this.root.style.display = 'none';

    const calendarHtml = TOURNAMENT_CALENDAR.map((round) => {
      const tMeta = TRACKS_BY_ID[round.trackId];
      return `
        <div class="champ-cal-chip" style="--track-accent:${tMeta.accentColor}">
          <span class="champ-cal-round">R${round.roundNumber}</span>
          <span class="champ-cal-name">${tMeta.name.toUpperCase()}</span>
        </div>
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
      <div class="arcade-sheet setup-sheet champ-setup-sheet">
        <header class="sheet-header">
          <div class="sheet-title-wrap">
            <div class="sheet-checker" aria-hidden="true"></div>
            <h2 class="sheet-title">${UI_ICONS.trophy} WORLD GP CHAMPIONSHIP</h2>
          </div>
          <button type="button" class="arcade-back-btn" id="champ-back-btn">
            <span>${UI_ICONS.back} BACK <kbd class="hint-desktop">ESC</kbd></span>
          </button>
        </header>

        <div class="setup-scroll">
          <div class="setup-section-label">5-ROUND SEASON CALENDAR (25-18-15-12-10 +1 FL)</div>
          <div class="champ-calendar-strip">${calendarHtml}</div>

          <div class="setup-section-label">SELECT CHAMPIONSHIP RULESET</div>
          <div class="champ-ruleset-grid">
            <button type="button" class="champ-rule-btn is-selected" data-ruleset="skills" aria-pressed="true">
              <span class="champ-rule-inner">
                <span class="champ-rule-title">COMBAT GP (SKILLS ON)</span>
                <span class="champ-rule-sub">All Character Abilities + Energy Pads Active</span>
              </span>
            </button>
            <button type="button" class="champ-rule-btn" data-ruleset="no_skills" aria-pressed="false">
              <span class="champ-rule-inner">
                <span class="champ-rule-title">PURE GP (SKILLS OFF)</span>
                <span class="champ-rule-sub">Pure GP Driving &mdash; No Abilities, Pure Pace</span>
              </span>
            </button>
          </div>

          <div class="setup-section-label">SELECT DRIVER (POLE GRID ORDER ROUNDS 2-5)</div>
          <div class="gp-racer-grid">${cardsHtml}</div>
        </div>

        <footer class="setup-footer">
          <span class="setup-hint hint-desktop"><kbd>1</kbd>-<kbd>5</kbd> Driver &bull; <kbd>ENTER</kbd> Launch</span>
          <span class="setup-hint hint-touch">Tap Driver &bull; Launch</span>
          <button type="button" class="gp-hero-btn is-champ" id="champ-start-btn">
            <span>${UI_ICONS.trophy} START CHAMPIONSHIP</span>
          </button>
        </footer>
      </div>
    `;
    container.appendChild(this.root);

    this.rulesetBtns.push(
      ...Array.from(this.root.querySelectorAll<HTMLButtonElement>('.champ-rule-btn')),
    );
    this.cards.push(
      ...Array.from(this.root.querySelectorAll<HTMLButtonElement>('.gp-racer-card')),
    );
    this.backBtn = this.root.querySelector('#champ-back-btn')!;
    this.startBtn = this.root.querySelector('#champ-start-btn')!;

    wireHoverSound(this.root, this.audio);

    for (const rBtn of this.rulesetBtns) {
      rBtn.addEventListener('click', () => {
        const mode = (rBtn.dataset.ruleset ?? 'skills') as TournamentRuleset;
        this.audio.playUiToggle();
        this.selectRuleset(mode);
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

  public getSelectedRuleset(): TournamentRuleset {
    return this.selectedRuleset;
  }

  public selectRuleset(ruleset: TournamentRuleset): void {
    this.selectedRuleset = ruleset;
    this.rulesetBtns.forEach((b) => {
      const active = b.dataset.ruleset === ruleset;
      b.classList.toggle('is-selected', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  public selectCharacter(characterId: CharacterId): void {
    this.selectedCharacter = characterId;
    this.cards.forEach((c) => {
      c.classList.toggle('is-selected', c.dataset.char === characterId);
    });
    this.callbacks.onSelectCharacter(characterId);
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

  private confirmStart(): void {
    this.audio.playUiConfirm();
    this.callbacks.onStartChampionship(this.selectedCharacter, this.selectedRuleset);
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

import type { KartInputFrame } from '../sim/KartSim.ts';
import { UI_ICONS } from './icons.ts';

type TouchControlId = 'left' | 'right' | 'drift' | 'skill' | 'brake';

export interface TouchSkillSyncState {
  readonly visible: boolean;
  readonly locked: boolean;
  readonly ready: boolean;
  readonly badgeText: string;
  readonly accentCss: string;
  readonly iconSvg: string;
}

export class TouchControls {
  private readonly root: HTMLDivElement;
  private readonly pauseBtn: HTMLButtonElement;
  private readonly leftBtn: HTMLButtonElement;
  private readonly rightBtn: HTMLButtonElement;
  private readonly driftBtn: HTMLButtonElement;
  private readonly skillBtn: HTMLButtonElement;
  private readonly skillIconEl: HTMLSpanElement;
  private readonly skillLabelEl: HTMLSpanElement;
  private readonly brakeBtn: HTMLButtonElement;

  private readonly activePointers = new Map<TouchControlId, Set<number>>([
    ['left', new Set()],
    ['right', new Set()],
    ['drift', new Set()],
    ['skill', new Set()],
    ['brake', new Set()],
  ]);

  private readonly buttons = new Map<TouchControlId, HTMLButtonElement>();
  private readonly onPauseRequest: () => void;

  private visible = false;
  private lastSkillVisible: boolean | null = null;
  private lastSkillLocked: boolean | null = null;
  private lastSkillReady: boolean | null = null;
  private lastSkillBadge = '';
  private lastSkillAccent = '';
  private lastSkillIcon = '';

  private readonly clearAllHandler: () => void;

  constructor(container: HTMLElement, onPauseRequest: () => void) {
    this.onPauseRequest = onPauseRequest;

    this.root = document.createElement('div');
    this.root.id = 'touch-controls';
    this.root.style.display = 'none';
    this.root.innerHTML = `
      <button type="button" class="touch-pause-btn" id="touch-pause-btn" aria-label="Pause Race">
        <span>${UI_ICONS.pause}</span>
      </button>

      <div class="touch-zone touch-zone-left">
        <button type="button" class="touch-pad touch-steer-btn" id="touch-btn-left" aria-label="Steer Left">
          <span class="touch-arrow">&#9664;</span>
        </button>
        <button type="button" class="touch-pad touch-steer-btn" id="touch-btn-right" aria-label="Steer Right">
          <span class="touch-arrow">&#9654;</span>
        </button>
      </div>

      <div class="touch-zone touch-zone-right">
        <div class="touch-right-top">
          <button type="button" class="touch-pad touch-brake-btn" id="touch-btn-brake" aria-label="Brake or Reverse">
            <span class="touch-btn-txt">BRAKE</span>
          </button>
          <button type="button" class="touch-pad touch-skill-btn" id="touch-btn-skill" aria-label="Activate Skill">
            <span class="touch-skill-icon" id="touch-skill-icon"></span>
            <span class="touch-skill-label" id="touch-skill-label">SKILL</span>
          </button>
        </div>
        <button type="button" class="touch-pad touch-drift-btn" id="touch-btn-drift" aria-label="Hop and Drift">
          <span class="touch-drift-txt">DRIFT</span>
        </button>
      </div>
    `;
    container.appendChild(this.root);

    this.pauseBtn = this.root.querySelector('#touch-pause-btn')!;
    this.leftBtn = this.root.querySelector('#touch-btn-left')!;
    this.rightBtn = this.root.querySelector('#touch-btn-right')!;
    this.driftBtn = this.root.querySelector('#touch-btn-drift')!;
    this.skillBtn = this.root.querySelector('#touch-btn-skill')!;
    this.skillIconEl = this.root.querySelector('#touch-skill-icon')!;
    this.skillLabelEl = this.root.querySelector('#touch-skill-label')!;
    this.brakeBtn = this.root.querySelector('#touch-btn-brake')!;

    this.buttons.set('left', this.leftBtn);
    this.buttons.set('right', this.rightBtn);
    this.buttons.set('drift', this.driftBtn);
    this.buttons.set('skill', this.skillBtn);
    this.buttons.set('brake', this.brakeBtn);

    this.wirePad('left', this.leftBtn);
    this.wirePad('right', this.rightBtn);
    this.wirePad('drift', this.driftBtn);
    this.wirePad('skill', this.skillBtn);
    this.wirePad('brake', this.brakeBtn);

    this.pauseBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.clearAll();
      this.onPauseRequest();
    });

    this.root.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });

    this.clearAllHandler = () => {
      this.clearAll();
    };
    window.addEventListener('blur', this.clearAllHandler);
    document.addEventListener('visibilitychange', this.clearAllHandler);
  }

  private wirePad(id: TouchControlId, btn: HTMLButtonElement): void {
    const down = (e: PointerEvent) => {
      e.preventDefault();
      const set = this.activePointers.get(id)!;
      set.add(e.pointerId);
      btn.classList.add('is-pressed');
      if (btn.setPointerCapture) {
        try {
          btn.setPointerCapture(e.pointerId);
        } catch {
          // Ignore if capture is unsupported
        }
      }
    };

    const up = (e: PointerEvent) => {
      e.preventDefault();
      const set = this.activePointers.get(id)!;
      if (set.delete(e.pointerId) && set.size === 0) {
        btn.classList.remove('is-pressed');
      }
    };

    btn.addEventListener('pointerdown', down);
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointercancel', up);
    btn.addEventListener('pointerleave', up);
  }

  public clearAll(): void {
    for (const [id, set] of this.activePointers.entries()) {
      set.clear();
      this.buttons.get(id)?.classList.remove('is-pressed');
    }
  }

  public setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.root.style.display = visible ? 'block' : 'none';
    if (!visible) {
      this.clearAll();
    }
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public syncSkillState(state: TouchSkillSyncState): void {
    if (this.lastSkillVisible !== state.visible) {
      this.lastSkillVisible = state.visible;
      this.skillBtn.style.display = state.visible ? 'flex' : 'none';
    }
    if (!state.visible) return;

    if (this.lastSkillLocked !== state.locked) {
      this.lastSkillLocked = state.locked;
      this.skillBtn.classList.toggle('is-locked', state.locked);
    }
    if (this.lastSkillReady !== state.ready) {
      this.lastSkillReady = state.ready;
      this.skillBtn.classList.toggle('is-ready', state.ready);
    }
    if (this.lastSkillAccent !== state.accentCss) {
      this.lastSkillAccent = state.accentCss;
      this.skillBtn.style.setProperty('--touch-skill-accent', state.accentCss);
    }
    if (this.lastSkillIcon !== state.iconSvg) {
      this.lastSkillIcon = state.iconSvg;
      this.skillIconEl.innerHTML = state.iconSvg;
    }
    if (this.lastSkillBadge !== state.badgeText) {
      this.lastSkillBadge = state.badgeText;
      this.skillLabelEl.textContent = state.badgeText;
    }
  }

  public sampleInput(): KartInputFrame {
    if (!this.visible) {
      return { throttle: 0, brake: 0, steer: 0, drift: false, skill: false };
    }
    const leftHeld = (this.activePointers.get('left')?.size ?? 0) > 0;
    const rightHeld = (this.activePointers.get('right')?.size ?? 0) > 0;
    const brakeHeld = (this.activePointers.get('brake')?.size ?? 0) > 0;
    const driftHeld = (this.activePointers.get('drift')?.size ?? 0) > 0;
    const skillHeld = (this.activePointers.get('skill')?.size ?? 0) > 0;

    return {
      throttle: brakeHeld ? 0 : 1,
      brake: brakeHeld ? 1 : 0,
      steer: (rightHeld ? 1 : 0) - (leftHeld ? 1 : 0),
      drift: driftHeld,
      skill: skillHeld,
    };
  }

  public dispose(): void {
    window.removeEventListener('blur', this.clearAllHandler);
    document.removeEventListener('visibilitychange', this.clearAllHandler);
    this.root.remove();
  }
}

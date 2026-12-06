import { RACER_ROSTER } from '../config/raceConfig.ts';
import { SKILL_BY_RACER_ID } from '../config/skills.ts';

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

export class CharacterSelect {
  private readonly root: HTMLDivElement;
  private readonly cards: HTMLButtonElement[] = [];
  private readonly startBtn: HTMLButtonElement;
  private readonly keyHandler: (e: KeyboardEvent) => void;

  private selectedSlot = 0;
  private visible = true;
  private readonly onStart: (slotIndex: number) => void;

  constructor(
    container: HTMLElement,
    initialSlot: number,
    onStart: (slotIndex: number) => void,
  ) {
    this.selectedSlot = initialSlot;
    this.onStart = onStart;

    this.root = document.createElement('div');
    this.root.id = 'char-select';

    const cardsHtml = RACER_ROSTER.map((racer, idx) => {
      const skill = SKILL_BY_RACER_ID[racer.id];
      const colorCss = hexToCss(racer.colorHex);
      return `
        <button type="button" class="char-card ${idx === this.selectedSlot ? 'is-selected' : ''}" data-slot="${idx}">
          <div class="char-card-top">
            <span class="char-swatch" style="background:${colorCss}"></span>
            <span class="char-name">${racer.name}</span>
            <span class="char-key">[${idx + 1}]</span>
          </div>
          <div class="char-skill" style="color:${skill.accentCss}">
            ${skill.name} <span class="char-cd">${skill.cooldownSeconds.toFixed(0)}s CD</span>
          </div>
          <div class="char-desc">${skill.shortDesc}</div>
        </button>
      `;
    }).join('');

    this.root.innerHTML = `
      <div class="char-panel">
        <div class="char-kicker">4-PLAYER KART RACER</div>
        <h1 class="char-title">SELECT YOUR RACER</h1>
        <div class="char-grid">${cardsHtml}</div>
        <div class="char-footer">
          <span class="char-controls">WASD/Arrows: Drive &bull; Space: Drift &bull; Shift / E: Skill</span>
          <button type="button" class="char-start-btn" id="char-start-btn">Start Race</button>
        </div>
      </div>
    `;
    container.appendChild(this.root);

    this.cards.push(
      ...Array.from(this.root.querySelectorAll<HTMLButtonElement>('.char-card')),
    );
    this.startBtn = this.root.querySelector('#char-start-btn')!;

    for (const card of this.cards) {
      card.addEventListener('click', () => {
        const slot = Number(card.dataset.slot ?? '0');
        this.selectSlot(slot);
      });
      card.addEventListener('dblclick', () => {
        this.confirmStart();
      });
    }

    this.startBtn.addEventListener('click', () => {
      this.confirmStart();
    });

    this.keyHandler = (e: KeyboardEvent) => {
      if (!this.visible) return;
      if (e.key >= '1' && e.key <= '4') {
        this.selectSlot(Number(e.key) - 1);
      } else if (e.code === 'ArrowRight' || e.code === 'KeyD') {
        e.preventDefault();
        this.selectSlot((this.selectedSlot + 1) % RACER_ROSTER.length);
      } else if (e.code === 'ArrowLeft' || e.code === 'KeyA') {
        e.preventDefault();
        this.selectSlot(
          (this.selectedSlot - 1 + RACER_ROSTER.length) % RACER_ROSTER.length,
        );
      } else if (e.code === 'Enter') {
        e.preventDefault();
        this.confirmStart();
      }
    };
    window.addEventListener('keydown', this.keyHandler);

    this.startBtn.focus();
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public show(): void {
    this.visible = true;
    this.root.style.display = 'flex';
    this.startBtn.focus();
  }

  public hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  public selectSlot(slot: number): void {
    this.selectedSlot = Math.max(0, Math.min(RACER_ROSTER.length - 1, slot));
    this.cards.forEach((c, idx) => {
      c.classList.toggle('is-selected', idx === this.selectedSlot);
    });
  }

  private confirmStart(): void {
    this.hide();
    this.onStart(this.selectedSlot);
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.keyHandler);
    this.root.remove();
  }
}

import { RACER_ROSTER } from '../config/raceConfig.ts';
import { SKILL_BY_RACER_ID } from '../config/skills.ts';
import { TRACK_CATALOG, type TrackId } from '../config/tracks.ts';

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

export class CharacterSelect {
  private readonly root: HTMLDivElement;
  private readonly trackCards: HTMLButtonElement[] = [];
  private readonly cards: HTMLButtonElement[] = [];
  private readonly startBtn: HTMLButtonElement;
  private readonly keyHandler: (e: KeyboardEvent) => void;

  private selectedSlot = 0;
  private selectedTrackId: TrackId = 'sunset_circuit';
  private visible = true;
  private readonly onSelectTrack: (trackId: TrackId) => void;
  private readonly onStart: (slotIndex: number, trackId: TrackId) => void;

  constructor(
    container: HTMLElement,
    initialSlot: number,
    initialTrackId: TrackId,
    onSelectTrack: (trackId: TrackId) => void,
    onStart: (slotIndex: number, trackId: TrackId) => void,
  ) {
    this.selectedSlot = initialSlot;
    this.selectedTrackId = initialTrackId;
    this.onSelectTrack = onSelectTrack;
    this.onStart = onStart;

    this.root = document.createElement('div');
    this.root.id = 'char-select';

    const tracksHtml = TRACK_CATALOG.map((track) => {
      return `
        <button type="button" class="track-card ${track.id === this.selectedTrackId ? 'is-selected' : ''}" data-track="${track.id}">
          <div class="track-card-top">
            <span class="track-swatch" style="background:${track.accentColor}"></span>
            <span class="track-name">${track.name}</span>
            <span class="track-len">${track.lengthLabel}</span>
          </div>
          <div class="track-sub">${track.subtitle}</div>
        </button>
      `;
    }).join('');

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
        <div class="char-kicker">SOLO GRAND PRIX</div>
        <h1 class="char-title">SELECT TRACK & RACER</h1>
        <div class="track-grid">${tracksHtml}</div>
        <div class="char-grid">${cardsHtml}</div>
        <div class="char-footer">
          <span class="char-controls">WASD/Arrows: Drive &bull; Space: Drift &bull; Shift / E: Skill</span>
          <button type="button" class="char-start-btn" id="char-start-btn">Start Race</button>
        </div>
      </div>
    `;
    container.appendChild(this.root);

    this.trackCards.push(
      ...Array.from(this.root.querySelectorAll<HTMLButtonElement>('.track-card')),
    );
    this.cards.push(
      ...Array.from(this.root.querySelectorAll<HTMLButtonElement>('.char-card')),
    );
    this.startBtn = this.root.querySelector('#char-start-btn')!;

    for (const tCard of this.trackCards) {
      tCard.addEventListener('click', () => {
        const trackId = (tCard.dataset.track ?? 'sunset_circuit') as TrackId;
        this.selectTrack(trackId);
      });
    }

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

  public show(trackId?: TrackId): void {
    if (trackId) {
      this.selectedTrackId = trackId;
      this.trackCards.forEach((c) => {
        c.classList.toggle('is-selected', c.dataset.track === trackId);
      });
    }
    this.visible = true;
    this.root.style.display = 'flex';
    this.startBtn.focus();
  }

  public hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  public selectTrack(trackId: TrackId): void {
    this.selectedTrackId = trackId;
    this.trackCards.forEach((c) => {
      c.classList.toggle('is-selected', c.dataset.track === trackId);
    });
    this.onSelectTrack(trackId);
  }

  public selectSlot(slot: number): void {
    this.selectedSlot = Math.max(0, Math.min(RACER_ROSTER.length - 1, slot));
    this.cards.forEach((c, idx) => {
      c.classList.toggle('is-selected', idx === this.selectedSlot);
    });
  }

  private confirmStart(): void {
    this.hide();
    this.onStart(this.selectedSlot, this.selectedTrackId);
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.keyHandler);
    this.root.remove();
  }
}

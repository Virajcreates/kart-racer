export class RotateOverlay {
  private readonly root: HTMLDivElement;
  private visible = false;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.id = 'rotate-overlay';
    this.root.style.display = 'none';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', 'Rotate device to landscape');

    this.root.innerHTML = `
      <div class="rotate-card">
        <div class="sheet-checker" aria-hidden="true"></div>
        <div class="rotate-icon-wrap" aria-hidden="true">
          <svg class="rotate-phone-svg" viewBox="0 0 80 80" width="76" height="76" fill="none">
            <rect class="rotate-phone-body" x="24" y="12" width="32" height="54" rx="5" stroke="currentColor" stroke-width="3.5" fill="rgba(18, 25, 42, 0.9)" />
            <circle cx="40" cy="59" r="2.2" fill="#fbbf24" />
            <line x1="34" y1="18" x2="46" y2="18" stroke="#00f5ff" stroke-width="2.4" stroke-linecap="round" />
            <path d="M13 38 A27 27 0 0 1 32 13" stroke="#fbbf24" stroke-width="3" stroke-linecap="round" />
            <polygon points="34,13 26,9 28,17" fill="#fbbf24" />
            <path d="M67 42 A27 27 0 0 1 48 67" stroke="#00f5ff" stroke-width="3" stroke-linecap="round" />
            <polygon points="46,67 54,71 52,63" fill="#00f5ff" />
          </svg>
        </div>
        <h2 class="rotate-title">ROTATE DEVICE TO LANDSCAPE</h2>
        <p class="rotate-sub">Best played horizontally</p>
      </div>
    `;

    container.appendChild(this.root);
  }

  public setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.root.style.display = visible ? 'flex' : 'none';
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public dispose(): void {
    this.root.remove();
  }
}

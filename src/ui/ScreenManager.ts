import type { AudioEngine } from '../audio/AudioEngine.ts';

export type ScreenId =
  | 'TITLE'
  | 'SOLO_SETUP'
  | 'TOURNAMENT_SETUP'
  | 'ONLINE_LOBBY'
  | 'HOW_TO_PLAY'
  | 'SETTINGS'
  | 'RACING'
  | 'PAUSE'
  | 'RESULTS';

export type UiNavAction = 'up' | 'down' | 'left' | 'right' | 'confirm' | 'cancel' | 'pause';

export interface GameScreen {
  readonly id: ScreenId;
  onEnter(): void;
  onExit(): void;
  onSuspend?(): void;
  onResume?(): void;
  handleKeyDown?(e: KeyboardEvent): boolean;
  handleNavAction?(action: UiNavAction): boolean;
}

export function getFocusableElements(root: HTMLElement): HTMLElement[] {
  const candidates = root.querySelectorAll<HTMLElement>(
    'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
  );
  const visible: HTMLElement[] = [];
  for (const el of candidates) {
    if (el.offsetParent !== null) {
      visible.push(el);
    }
  }
  return visible;
}

export function moveFocusInContainer(
  root: HTMLElement,
  dir: 'up' | 'down' | 'left' | 'right',
): boolean {
  const items = getFocusableElements(root);
  if (items.length === 0) return false;

  const active = document.activeElement as HTMLElement | null;
  const idx = active ? items.indexOf(active) : -1;
  if (idx === -1) {
    items[0].focus();
    return true;
  }

  // If currently focused on a range slider, Left/Right adjusts value instead of moving focus
  if (
    active instanceof HTMLInputElement &&
    active.type === 'range' &&
    (dir === 'left' || dir === 'right')
  ) {
    const step = Number(active.step || '5');
    const cur = Number(active.value || '0');
    const min = Number(active.min || '0');
    const max = Number(active.max || '100');
    const next = Math.max(min, Math.min(max, cur + (dir === 'right' ? step : -step)));
    if (next !== cur) {
      active.value = String(next);
      active.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  }

  const step = dir === 'down' || dir === 'right' ? 1 : -1;
  const nextIdx = (idx + step + items.length) % items.length;
  items[nextIdx].focus();
  return true;
}

export function wireHoverSound(root: HTMLElement, audio: AudioEngine): void {
  const handle = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const interactive = target.closest('button, input[type="range"]');
    if (interactive && !(interactive as HTMLButtonElement).disabled) {
      audio.playUiHover();
    }
  };
  root.addEventListener('pointerenter', handle, true);
  root.addEventListener('focusin', handle, true);
}

export class ScreenManager {
  private readonly registry = new Map<ScreenId, GameScreen>();
  private readonly stack: ScreenId[] = [];
  private readonly onStackChanged: ((top: ScreenId | null, stack: readonly ScreenId[]) => void) | null;
  private readonly keyHandler: (e: KeyboardEvent) => void;

  private padCooldown = 0;
  private prevBtnA = false;
  private prevBtnB = false;
  private prevBtnStart = false;
  private onGlobalPauseRequest: (() => void) | null = null;
  private inputBlockedCheck: (() => boolean) | null = null;

  constructor(
    onStackChanged?: (top: ScreenId | null, stack: readonly ScreenId[]) => void,
  ) {
    this.onStackChanged = onStackChanged ?? null;
    this.keyHandler = (e: KeyboardEvent) => {
      if (this.inputBlockedCheck?.()) {
        if (e.code === 'Space' || e.code.startsWith('Arrow') || e.code === 'Enter' || e.code === 'Escape') {
          e.preventDefault();
        }
        return;
      }
      const top = this.current();
      if (!top) return;
      const screen = this.registry.get(top);
      if (!screen) return;

      if (top === 'RACING') {
        if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat) {
          e.preventDefault();
          this.onGlobalPauseRequest?.();
        }
        return;
      }

      if (screen.handleKeyDown && screen.handleKeyDown(e)) {
        return;
      }

      const isTextInput =
        e.target instanceof HTMLInputElement &&
        e.target.type !== 'range' &&
        e.target.type !== 'checkbox';
      if (isTextInput) {
        if (e.code === 'Escape' && screen.handleNavAction) {
          e.preventDefault();
          screen.handleNavAction('cancel');
        }
        return;
      }

      if (screen.handleNavAction) {
        if (e.code === 'ArrowUp' || e.code === 'KeyW') {
          e.preventDefault();
          screen.handleNavAction('up');
        } else if (e.code === 'ArrowDown' || e.code === 'KeyS') {
          e.preventDefault();
          screen.handleNavAction('down');
        } else if (e.code === 'ArrowLeft' || e.code === 'KeyA') {
          e.preventDefault();
          screen.handleNavAction('left');
        } else if (e.code === 'ArrowRight' || e.code === 'KeyD') {
          e.preventDefault();
          screen.handleNavAction('right');
        } else if (e.code === 'Enter') {
          const active = document.activeElement;
          if (active instanceof HTMLButtonElement) {
            e.preventDefault();
            active.click();
          } else {
            e.preventDefault();
            screen.handleNavAction('confirm');
          }
        } else if (e.code === 'Escape' && !e.repeat) {
          e.preventDefault();
          screen.handleNavAction('cancel');
        } else if (e.code === 'KeyP' && !e.repeat && top === 'PAUSE') {
          e.preventDefault();
          screen.handleNavAction('cancel');
        }
      }
    };
    window.addEventListener('keydown', this.keyHandler);
  }

  public setPauseHandler(handler: () => void): void {
    this.onGlobalPauseRequest = handler;
  }

  public setInputBlockedCheck(check: () => boolean): void {
    this.inputBlockedCheck = check;
  }

  public register(screen: GameScreen): void {
    this.registry.set(screen.id, screen);
  }

  public current(): ScreenId | null {
    return this.stack.length > 0 ? this.stack[this.stack.length - 1] : null;
  }

  public getStack(): readonly ScreenId[] {
    return this.stack;
  }

  public has(id: ScreenId): boolean {
    return this.stack.includes(id);
  }

  public push(id: ScreenId): void {
    const prevTop = this.current();
    if (prevTop === id) return;
    if (prevTop) {
      this.registry.get(prevTop)?.onSuspend?.();
    }
    this.stack.push(id);
    this.registry.get(id)?.onEnter();
    this.emitChange();
  }

  public pop(): ScreenId | null {
    if (this.stack.length <= 1) return null;
    const popped = this.stack.pop()!;
    this.registry.get(popped)?.onExit();
    const newTop = this.current();
    if (newTop) {
      const target = this.registry.get(newTop);
      if (target?.onResume) {
        target.onResume();
      } else {
        target?.onEnter();
      }
    }
    this.emitChange();
    return popped;
  }

  public replaceTop(id: ScreenId): void {
    const prevTop = this.stack.pop();
    if (prevTop) {
      this.registry.get(prevTop)?.onExit();
    }
    this.stack.push(id);
    this.registry.get(id)?.onEnter();
    this.emitChange();
  }

  public resetTo(id: ScreenId): void {
    while (this.stack.length > 0) {
      const top = this.stack.pop()!;
      this.registry.get(top)?.onExit();
    }
    this.stack.push(id);
    this.registry.get(id)?.onEnter();
    this.emitChange();
  }

  private emitChange(): void {
    this.onStackChanged?.(this.current(), [...this.stack]);
  }

  public pollGamepad(dt: number): void {
    if (this.inputBlockedCheck?.()) {
      return;
    }
    if (this.padCooldown > 0) {
      this.padCooldown = Math.max(0, this.padCooldown - dt);
    }
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    let pad: Gamepad | null = null;
    for (const p of pads) {
      if (p && p.connected) {
        pad = p;
        break;
      }
    }
    if (!pad) {
      this.prevBtnA = false;
      this.prevBtnB = false;
      this.prevBtnStart = false;
      return;
    }

    const btnA = Boolean(pad.buttons[0]?.pressed);
    const btnB = Boolean(pad.buttons[1]?.pressed);
    const btnStart = Boolean(pad.buttons[9]?.pressed);

    const justA = btnA && !this.prevBtnA;
    const justB = btnB && !this.prevBtnB;
    const justStart = btnStart && !this.prevBtnStart;
    this.prevBtnA = btnA;
    this.prevBtnB = btnB;
    this.prevBtnStart = btnStart;

    const top = this.current();
    if (!top) return;

    if (justStart) {
      if (top === 'RACING') {
        this.onGlobalPauseRequest?.();
      } else if (top === 'PAUSE') {
        this.registry.get(top)?.handleNavAction?.('cancel');
      }
      return;
    }

    if (top === 'RACING') return;
    const screen = this.registry.get(top);
    if (!screen) return;

    if (justA) {
      const active = document.activeElement;
      if (active instanceof HTMLButtonElement) {
        active.click();
      } else {
        screen.handleNavAction?.('confirm');
      }
      return;
    }

    if (justB) {
      screen.handleNavAction?.('cancel');
      return;
    }

    if (this.padCooldown <= 0) {
      const axX = pad.axes[0] ?? 0;
      const axY = pad.axes[1] ?? 0;
      const dUp = Boolean(pad.buttons[12]?.pressed) || axY < -0.58;
      const dDown = Boolean(pad.buttons[13]?.pressed) || axY > 0.58;
      const dLeft = Boolean(pad.buttons[14]?.pressed) || axX < -0.58;
      const dRight = Boolean(pad.buttons[15]?.pressed) || axX > 0.58;

      if (dUp) {
        screen.handleNavAction?.('up');
        this.padCooldown = 0.2;
      } else if (dDown) {
        screen.handleNavAction?.('down');
        this.padCooldown = 0.2;
      } else if (dLeft) {
        screen.handleNavAction?.('left');
        this.padCooldown = 0.2;
      } else if (dRight) {
        screen.handleNavAction?.('right');
        this.padCooldown = 0.2;
      }
    }
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.keyHandler);
  }
}

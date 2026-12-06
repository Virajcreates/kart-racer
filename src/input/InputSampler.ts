import type { KartInputFrame } from '../sim/KartSim.ts';

const STICK_DEADZONE = 0.18;
const STICK_CURVE = 1.25;

function applyRadialDeadzone(x: number, y: number): { x: number; y: number } {
  const mag = Math.hypot(x, y);
  if (mag <= STICK_DEADZONE) {
    return { x: 0, y: 0 };
  }
  const scaled = Math.min((mag - STICK_DEADZONE) / (1 - STICK_DEADZONE), 1);
  const curved = Math.pow(scaled, STICK_CURVE);
  return {
    x: (x / mag) * curved,
    y: (y / mag) * curved,
  };
}

export class InputSampler {
  private readonly heldCodes = new Set<string>();
  private resetQueued = false;

  private readonly onKeyDown: (e: KeyboardEvent) => void;
  private readonly onKeyUp: (e: KeyboardEvent) => void;
  private readonly onBlur: () => void;

  constructor() {
    this.onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (
        e.code === 'Space' ||
        e.code === 'ArrowUp' ||
        e.code === 'ArrowDown' ||
        e.code === 'ArrowLeft' ||
        e.code === 'ArrowRight'
      ) {
        e.preventDefault();
      }
      if (e.code === 'KeyR' && !e.repeat) {
        this.resetQueued = true;
      }
      this.heldCodes.add(e.code);
    };

    this.onKeyUp = (e: KeyboardEvent) => {
      this.heldCodes.delete(e.code);
    };

    this.onBlur = () => {
      this.heldCodes.clear();
    };

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  public consumeResetPressed(): boolean {
    const val = this.resetQueued;
    this.resetQueued = false;
    return val;
  }

  public sample(): KartInputFrame {
    let throttle =
      this.heldCodes.has('KeyW') || this.heldCodes.has('ArrowUp') ? 1 : 0;
    let brake =
      this.heldCodes.has('KeyS') || this.heldCodes.has('ArrowDown') ? 1 : 0;

    const left =
      this.heldCodes.has('KeyA') || this.heldCodes.has('ArrowLeft') ? 1 : 0;
    const right =
      this.heldCodes.has('KeyD') || this.heldCodes.has('ArrowRight') ? 1 : 0;
    let steer = right - left;

    // Space is dedicated to Hop/Drift; Shift/E trigger active character Skill
    let drift = this.heldCodes.has('Space');
    let skill =
      this.heldCodes.has('ShiftLeft') ||
      this.heldCodes.has('ShiftRight') ||
      this.heldCodes.has('KeyE');

    // Merge first connected gamepad if available
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const pad of pads) {
      if (!pad || !pad.connected) continue;
      const filtered = applyRadialDeadzone(pad.axes[0] ?? 0, pad.axes[1] ?? 0);
      if (Math.abs(filtered.x) > Math.abs(steer)) {
        steer = filtered.x;
      }
      const rt = pad.buttons[7]?.value ?? 0;
      const lt = pad.buttons[6]?.value ?? 0;
      const btnA = pad.buttons[0]?.pressed ? 1 : 0;
      const btnB = pad.buttons[1]?.pressed ? 1 : 0;
      const btnX = pad.buttons[2]?.pressed ?? false;
      const btnY = pad.buttons[3]?.pressed ?? false;
      const btnRB = pad.buttons[5]?.pressed ?? false;
      const btnLB = pad.buttons[4]?.pressed ?? false;

      throttle = Math.max(throttle, rt, btnA);
      brake = Math.max(brake, lt, btnB);
      drift = drift || btnRB;
      skill = skill || btnX || btnY || btnLB;
      break;
    }

    return {
      throttle,
      brake,
      steer: Math.max(-1, Math.min(1, steer)),
      drift,
      skill,
    };
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.heldCodes.clear();
  }
}

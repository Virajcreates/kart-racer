export type PokiDeviceCategory = 'desktop' | 'tablet' | 'mobile';

interface PokiSDKGlobal {
  init?: () => Promise<void>;
  gameLoadingFinished?: () => void;
  gameplayStart?: () => void;
  gameplayStop?: () => void;
  commercialBreak?: (onStart?: () => void) => Promise<void>;
  getDeviceInfo?: () => { type?: string; deviceType?: string } | string;
}

declare global {
  interface Window {
    PokiSDK?: PokiSDKGlobal;
  }
}

let isInitialized = false;
let isLoadingNotified = false;
let isGameplayActive = false;
let isAdPlaying = false;
let activeBreakPromise: Promise<void> | null = null;

function getSdk(): PokiSDKGlobal | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.PokiSDK;
}

export async function initPoki(): Promise<void> {
  if (isInitialized) return;
  isInitialized = true;
  const sdk = getSdk();
  if (!sdk || typeof sdk.init !== 'function') {
    return;
  }
  try {
    await sdk.init();
  } catch {
    // Gracefully continue if blocked by ad-blocker or offline
  }
}

export function notifyLoadingFinished(): void {
  if (isLoadingNotified) return;
  isLoadingNotified = true;
  const sdk = getSdk();
  if (!sdk || typeof sdk.gameLoadingFinished !== 'function') {
    return;
  }
  try {
    sdk.gameLoadingFinished();
  } catch {
    // Non-fatal if SDK is unavailable
  }
}

export function gameplayStart(): void {
  if (isGameplayActive || isAdPlaying) return;
  isGameplayActive = true;
  const sdk = getSdk();
  if (!sdk || typeof sdk.gameplayStart !== 'function') {
    return;
  }
  try {
    sdk.gameplayStart();
  } catch {
    // Non-fatal
  }
}

export function gameplayStop(): void {
  if (!isGameplayActive || isAdPlaying) return;
  isGameplayActive = false;
  const sdk = getSdk();
  if (!sdk || typeof sdk.gameplayStop !== 'function') {
    return;
  }
  try {
    sdk.gameplayStop();
  } catch {
    // Non-fatal
  }
}

export function isPokiGameplayActive(): boolean {
  return isGameplayActive;
}

export function isPokiAdPlaying(): boolean {
  return isAdPlaying;
}

export async function runCommercialBreak(
  onPauseAudio: () => void,
  onResumeAudio: () => void,
): Promise<void> {
  if (activeBreakPromise) {
    return activeBreakPromise;
  }
  gameplayStop();

  const sdk = getSdk();
  const commercialBreakFn = sdk?.commercialBreak;
  if (typeof commercialBreakFn !== 'function') {
    return;
  }

  isAdPlaying = true;
  let audioPausedByBreak = false;

  const task = (async () => {
    try {
      await commercialBreakFn.call(sdk, () => {
        audioPausedByBreak = true;
        onPauseAudio();
      });
    } catch {
      // Ad blocked or skipped — restore cleanly
    } finally {
      isAdPlaying = false;
      activeBreakPromise = null;
      if (audioPausedByBreak) {
        onResumeAudio();
      } else {
        // Ensure audio stays cleanly resumed even if onStart never fired
        onResumeAudio();
      }
    }
  })();

  activeBreakPromise = task;
  return task;
}

export function getPokiDeviceCategory(): PokiDeviceCategory {
  const sdk = getSdk();
  if (sdk && typeof sdk.getDeviceInfo === 'function') {
    try {
      const info = sdk.getDeviceInfo();
      const raw =
        typeof info === 'string'
          ? info.toLowerCase()
          : (info?.type ?? info?.deviceType ?? '').toLowerCase();
      if (raw.includes('tablet')) return 'tablet';
      if (raw.includes('mobile')) return 'mobile';
      if (raw.includes('desktop')) {
        // Verify iPadOS Safari desktop UA fallback via touch points
        if (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1) {
          return 'tablet';
        }
        return 'desktop';
      }
    } catch {
      // Fall through to heuristic detection
    }
  }

  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return 'desktop';
  }

  const ua = navigator.userAgent || '';
  const hasTouch = navigator.maxTouchPoints > 0 || 'ontouchstart' in window;
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (hasTouch && /Macintosh/i.test(ua))) {
    return 'tablet';
  }
  if (/Mobi|Android|iPhone|iPod/i.test(ua)) {
    const shortEdge = Math.min(window.screen?.width ?? 0, window.screen?.height ?? 0);
    return shortEdge >= 600 ? 'tablet' : 'mobile';
  }
  if (hasTouch) {
    const shortEdge = Math.min(window.innerWidth || 0, window.innerHeight || 0);
    return shortEdge >= 600 ? 'tablet' : 'mobile';
  }
  return 'desktop';
}

export function isTouchCapableDevice(): boolean {
  if (getPokiDeviceCategory() !== 'desktop') return true;
  if (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0) return true;
  if (typeof window !== 'undefined' && 'ontouchstart' in window) return true;
  return false;
}

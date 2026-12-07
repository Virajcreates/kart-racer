export type ResolutionScaleCap = 1.0 | 1.25 | 1.5;

export interface UserSettings {
  readonly masterVolume: number;
  readonly engineVolume: number;
  readonly sfxVolume: number;
  readonly muted: boolean;
  readonly reducedMotion: boolean;
  readonly cameraShake: number;
  readonly playerName: string;
  readonly resolutionScale: ResolutionScaleCap;
  readonly shadowsEnabled: boolean;
}

const SETTINGS_STORAGE_KEY = 'turbo-kart-arena-settings-v1';
const LEGACY_AUDIO_KEY = 'kart-racer-audio-v1';
const LEGACY_MOTION_KEY = 'kart-racer-reduced-motion-v1';

type SettingsListener = (settings: UserSettings) => void;

function clamp01(val: unknown, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(0, Math.min(1, val));
}

function defaultPlayerName(): string {
  return `Racer-${Math.floor(100 + Math.random() * 900)}`;
}

function normalizeResolutionCap(val: unknown): ResolutionScaleCap {
  if (val === 1 || val === 1.0) return 1.0;
  if (val === 1.25) return 1.25;
  if (val === 1.5) return 1.5;
  return 1.25;
}

export class SettingsStore {
  private settings: UserSettings;
  private readonly listeners = new Set<SettingsListener>();

  constructor() {
    this.settings = this.load();
  }

  private load(): UserSettings {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let legacyMuted = false;
    let legacyVol = 0.75;
    let legacyReduced = prefersReduced;

    try {
      const legacyAudio = localStorage.getItem(LEGACY_AUDIO_KEY);
      if (legacyAudio) {
        const parsed = JSON.parse(legacyAudio) as { muted?: boolean; volume?: number };
        legacyMuted = Boolean(parsed.muted);
        legacyVol = clamp01(parsed.volume, 0.75);
      }
      const legacyMotion = localStorage.getItem(LEGACY_MOTION_KEY);
      if (legacyMotion === '1' || legacyMotion === '0') {
        legacyReduced = legacyMotion === '1';
      }
    } catch {
      // Ignore legacy read errors
    }

    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<UserSettings>;
        const cleanName =
          typeof parsed.playerName === 'string' && parsed.playerName.trim().length > 0
            ? parsed.playerName.trim().slice(0, 16)
            : defaultPlayerName();
        return {
          masterVolume: clamp01(parsed.masterVolume, legacyVol),
          engineVolume: clamp01(parsed.engineVolume, 0.7),
          sfxVolume: clamp01(parsed.sfxVolume, 0.85),
          muted: typeof parsed.muted === 'boolean' ? parsed.muted : legacyMuted,
          reducedMotion:
            typeof parsed.reducedMotion === 'boolean'
              ? parsed.reducedMotion
              : legacyReduced,
          cameraShake: clamp01(parsed.cameraShake, 1.0),
          playerName: cleanName,
          resolutionScale: normalizeResolutionCap(parsed.resolutionScale),
          shadowsEnabled:
            typeof parsed.shadowsEnabled === 'boolean' ? parsed.shadowsEnabled : true,
        };
      }
    } catch {
      // Ignore storage read errors
    }

    const initial: UserSettings = {
      masterVolume: legacyVol,
      engineVolume: 0.7,
      sfxVolume: 0.85,
      muted: legacyMuted,
      reducedMotion: legacyReduced,
      cameraShake: 1.0,
      playerName: defaultPlayerName(),
      resolutionScale: 1.25,
      shadowsEnabled: true,
    };
    this.save(initial);
    return initial;
  }

  private save(next: UserSettings): void {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage write errors
    }
  }

  public get(): UserSettings {
    return this.settings;
  }

  public update(patch: Partial<UserSettings>): void {
    const cleanName =
      patch.playerName !== undefined
        ? patch.playerName.trim().slice(0, 16) || 'Racer'
        : this.settings.playerName;

    const next: UserSettings = {
      masterVolume: clamp01(patch.masterVolume, this.settings.masterVolume),
      engineVolume: clamp01(patch.engineVolume, this.settings.engineVolume),
      sfxVolume: clamp01(patch.sfxVolume, this.settings.sfxVolume),
      muted: patch.muted !== undefined ? patch.muted : this.settings.muted,
      reducedMotion:
        patch.reducedMotion !== undefined
          ? patch.reducedMotion
          : this.settings.reducedMotion,
      cameraShake: clamp01(patch.cameraShake, this.settings.cameraShake),
      playerName: cleanName,
      resolutionScale:
        patch.resolutionScale !== undefined
          ? normalizeResolutionCap(patch.resolutionScale)
          : this.settings.resolutionScale,
      shadowsEnabled:
        patch.shadowsEnabled !== undefined
          ? patch.shadowsEnabled
          : this.settings.shadowsEnabled,
    };
    this.settings = next;
    this.save(next);
    for (const cb of this.listeners) {
      cb(next);
    }
  }

  public subscribe(cb: SettingsListener): () => void {
    this.listeners.add(cb);
    cb(this.settings);
    return () => {
      this.listeners.delete(cb);
    };
  }
}

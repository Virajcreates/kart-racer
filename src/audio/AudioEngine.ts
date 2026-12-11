const AUDIO_STORAGE_KEY = 'kart-racer-audio-v1';

export interface AudioSettings {
  muted: boolean;
  volume: number; // 0..1 master volume
  engineVolume: number; // 0..1
  sfxVolume: number; // 0..1
}

type AudioListener = (settings: AudioSettings) => void;
type UnlockListener = (unlocked: boolean) => void;

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private sfxBus: GainNode | null = null;
  private uiBus: GainNode | null = null;
  private engineBus: GainNode | null = null;

  private engineOscMain: OscillatorNode | null = null;
  private engineOscSub: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  private skidNoiseNode: AudioBufferSourceNode | null = null;
  private skidFilter: BiquadFilterNode | null = null;
  private skidGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private settings: AudioSettings;
  private readonly listeners = new Set<AudioListener>();
  private readonly unlockListeners = new Set<UnlockListener>();
  private readonly suspendReasons = new Set<'ad' | 'hidden' | 'rotate'>();
  private unlocked = false;
  private lastOrbWarnMs = 0;
  private lastWrongWayWarnMs = 0;
  private lastUiHoverMs = 0;

  private readonly unlockHandler: () => void;
  private readonly keyMuteHandler: (e: KeyboardEvent) => void;

  constructor(initial?: Partial<AudioSettings>) {
    this.settings = {
      ...this.loadSettings(),
      ...initial,
    };

    this.unlockHandler = () => {
      if (this.suspendReasons.size > 0) return;
      this.ensureInitialized();
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume().then(() => {
          this.checkUnlocked();
        });
      } else {
        this.checkUnlocked();
      }
    };

    this.keyMuteHandler = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.code === 'KeyM' && !e.repeat) {
        this.toggleMute();
      }
    };

    window.addEventListener('pointerdown', this.unlockHandler, { passive: true });
    window.addEventListener('keydown', this.unlockHandler, { passive: true });
    window.addEventListener('keydown', this.keyMuteHandler);
  }

  private checkUnlocked(): void {
    const isNow = Boolean(this.ctx && this.ctx.state === 'running');
    if (isNow !== this.unlocked) {
      this.unlocked = isNow;
      for (const cb of this.unlockListeners) {
        cb(isNow);
      }
    }
  }

  public isUnlocked(): boolean {
    return this.unlocked;
  }

  public subscribeUnlock(cb: UnlockListener): () => void {
    this.unlockListeners.add(cb);
    cb(this.unlocked);
    return () => {
      this.unlockListeners.delete(cb);
    };
  }

  private loadSettings(): AudioSettings {
    try {
      const raw = localStorage.getItem(AUDIO_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AudioSettings>;
        return {
          muted: Boolean(parsed.muted),
          volume:
            typeof parsed.volume === 'number'
              ? Math.max(0, Math.min(1, parsed.volume))
              : 0.75,
          engineVolume:
            typeof parsed.engineVolume === 'number'
              ? Math.max(0, Math.min(1, parsed.engineVolume))
              : 0.7,
          sfxVolume:
            typeof parsed.sfxVolume === 'number'
              ? Math.max(0, Math.min(1, parsed.sfxVolume))
              : 0.85,
        };
      }
    } catch {
      // Ignore storage read issues
    }
    return { muted: false, volume: 0.75, engineVolume: 0.7, sfxVolume: 0.85 };
  }

  private saveSettings(): void {
    try {
      localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // Ignore storage write issues
    }
  }

  private notify(): void {
    const snap = { ...this.settings };
    for (const cb of this.listeners) {
      cb(snap);
    }
  }

  public subscribe(cb: AudioListener): () => void {
    this.listeners.add(cb);
    cb({ ...this.settings });
    return () => {
      this.listeners.delete(cb);
    };
  }

  public getSettings(): AudioSettings {
    return { ...this.settings };
  }

  public applySettings(next: Partial<AudioSettings>): void {
    this.settings = {
      muted: next.muted !== undefined ? next.muted : this.settings.muted,
      volume:
        next.volume !== undefined
          ? Math.max(0, Math.min(1, next.volume))
          : this.settings.volume,
      engineVolume:
        next.engineVolume !== undefined
          ? Math.max(0, Math.min(1, next.engineVolume))
          : this.settings.engineVolume,
      sfxVolume:
        next.sfxVolume !== undefined
          ? Math.max(0, Math.min(1, next.sfxVolume))
          : this.settings.sfxVolume,
    };
    this.applyBusGains();
    this.saveSettings();
    this.notify();
  }

  public toggleMute(): void {
    this.settings = { ...this.settings, muted: !this.settings.muted };
    this.applyBusGains();
    this.saveSettings();
    this.notify();
  }

  public setMuted(muted: boolean): void {
    this.settings = { ...this.settings, muted };
    this.applyBusGains();
    this.saveSettings();
    this.notify();
  }

  public setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.settings = {
      ...this.settings,
      muted: clamped <= 0 ? true : false,
      volume: clamped,
    };
    this.applyBusGains();
    this.saveSettings();
    this.notify();
  }

  public setExternalSuspend(reason: 'ad' | 'hidden' | 'rotate', suspended: boolean): void {
    if (suspended) {
      this.suspendReasons.add(reason);
      this.silenceContinuous();
      this.applyBusGains();
      if (this.ctx && this.ctx.state === 'running') {
        void this.ctx.suspend().catch(() => {});
      }
    } else {
      this.suspendReasons.delete(reason);
      if (this.suspendReasons.size === 0) {
        if (this.ctx && this.ctx.state === 'suspended') {
          void this.ctx.resume().then(() => {
            this.applyBusGains();
            this.checkUnlocked();
          }).catch(() => {});
        } else {
          this.applyBusGains();
        }
      }
    }
  }

  public isExternallySuspended(): boolean {
    return this.suspendReasons.size > 0;
  }

  private applyBusGains(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    // Square slider values for perceptual dB loudness curve
    const masterEffective =
      this.settings.muted || this.suspendReasons.size > 0
        ? 0
        : this.settings.volume * this.settings.volume;
    this.masterGain.gain.setTargetAtTime(masterEffective, now, 0.02);

    if (this.engineBus) {
      const eng = 0.24 * (this.settings.engineVolume * this.settings.engineVolume);
      this.engineBus.gain.setTargetAtTime(eng, now, 0.025);
    }
    if (this.sfxBus) {
      const sfx = 0.78 * (this.settings.sfxVolume * this.settings.sfxVolume);
      this.sfxBus.gain.setTargetAtTime(sfx, now, 0.025);
    }
    if (this.uiBus) {
      // UI bus scales off SFX volume with a generous floor so UI clicks stay audible
      const sfxSq = this.settings.sfxVolume * this.settings.sfxVolume;
      const ui = 0.62 * Math.max(0.18, sfxSq);
      this.uiBus.gain.setTargetAtTime(ui, now, 0.025);
    }
  }

  private ensureInitialized(): void {
    if (this.ctx) return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;
    ctx.addEventListener('statechange', () => {
      this.checkUnlocked();
    });

    // Master <- Limiter Compressor <- [EngineBus, SfxBus, UiBus]
    const master = ctx.createGain();
    master.connect(ctx.destination);
    this.masterGain = master;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -6;
    comp.knee.value = 10;
    comp.ratio.value = 8;
    comp.attack.value = 0.003;
    comp.release.value = 0.15;
    comp.connect(master);
    this.compressor = comp;

    const sfx = ctx.createGain();
    sfx.gain.value = 0.75;
    sfx.connect(comp);
    this.sfxBus = sfx;

    const ui = ctx.createGain();
    ui.gain.value = 0.62;
    ui.connect(comp);
    this.uiBus = ui;

    const engBus = ctx.createGain();
    engBus.gain.value = 0.24;
    engBus.connect(comp);
    this.engineBus = engBus;

    // Continuous kart engine synthesizer
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 260;
    filter.Q.value = 2.2;

    const engGain = ctx.createGain();
    engGain.gain.value = 0;

    const oscMain = ctx.createOscillator();
    oscMain.type = 'sawtooth';
    oscMain.frequency.value = 54;

    const oscSub = ctx.createOscillator();
    oscSub.type = 'triangle';
    oscSub.frequency.value = 27;

    oscMain.connect(filter);
    oscSub.connect(filter);
    filter.connect(engGain);
    engGain.connect(engBus);

    oscMain.start();
    oscSub.start();

    this.engineOscMain = oscMain;
    this.engineOscSub = oscSub;
    this.engineFilter = filter;
    this.engineGain = engGain;

    // Shared 2-second noise buffer for drift screech + boost whooshes
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;

    const skid = ctx.createBufferSource();
    skid.buffer = buf;
    skid.loop = true;

    const skidFilter = ctx.createBiquadFilter();
    skidFilter.type = 'bandpass';
    skidFilter.frequency.value = 1450;
    skidFilter.Q.value = 3.8;

    const skidGain = ctx.createGain();
    skidGain.gain.value = 0;

    skid.connect(skidFilter);
    skidFilter.connect(skidGain);
    skidGain.connect(sfx);
    skid.start();

    this.skidNoiseNode = skid;
    this.skidFilter = skidFilter;
    this.skidGain = skidGain;

    this.applyBusGains();
    this.checkUnlocked();
  }

  public silenceContinuous(): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    this.engineGain?.gain.setTargetAtTime(0, now, 0.04);
    this.skidGain?.gain.setTargetAtTime(0, now, 0.04);
  }

  public updateContinuous(params: {
    readonly active: boolean;
    readonly speed: number;
    readonly isDrifting: boolean;
    readonly isBoosting: boolean;
    readonly isOffRoad: boolean;
  }): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    if (!params.active || this.settings.muted || this.suspendReasons.size > 0) {
      this.engineGain?.gain.setTargetAtTime(0, now, 0.08);
      this.skidGain?.gain.setTargetAtTime(0, now, 0.06);
      return;
    }

    const absSpeed = Math.abs(params.speed);
    const norm = Math.min(1.4, absSpeed / 38);
    const baseFreq = 52 + norm * 92 + (params.isBoosting ? 34 : 0);

    this.engineOscMain?.frequency.setTargetAtTime(baseFreq, now, 0.05);
    this.engineOscSub?.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.05);
    this.engineFilter?.frequency.setTargetAtTime(
      240 + norm * 520 + (params.isBoosting ? 420 : 0),
      now,
      0.06,
    );
    this.engineGain?.gain.setTargetAtTime(0.45 + norm * 0.35, now, 0.06);

    const skidLevel =
      params.isDrifting && absSpeed > 10
        ? 0.14
        : params.isOffRoad && absSpeed > 8
          ? 0.06
          : 0;
    this.skidFilter?.frequency.setTargetAtTime(
      params.isOffRoad && !params.isDrifting ? 620 : 1480,
      now,
      0.05,
    );
    this.skidGain?.gain.setTargetAtTime(skidLevel, now, 0.04);
  }

  private playToneOnBus(
    bus: GainNode | null,
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    gainPeak: number,
    delaySec = 0,
    jitter = 0.03,
  ): void {
    if (
      !this.ctx ||
      !bus ||
      this.ctx.state !== 'running' ||
      this.settings.muted ||
      this.suspendReasons.size > 0
    ) {
      return;
    }
    const t0 = this.ctx.currentTime + delaySec;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const pitchJitter = 1 - jitter + Math.random() * jitter * 2;

    osc.type = type;
    osc.frequency.setValueAtTime(freqStart * pitchJitter, t0);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(20, freqEnd * pitchJitter),
        t0 + duration,
      );
    }

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    osc.connect(gain);
    gain.connect(bus);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  private playTone(
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    gainPeak: number,
    delaySec = 0,
  ): void {
    this.playToneOnBus(this.sfxBus, freqStart, freqEnd, duration, type, gainPeak, delaySec, 0.03);
  }

  private playNoiseBurst(
    duration: number,
    filterFreqStart: number,
    filterFreqEnd: number,
    gainPeak: number,
  ): void {
    if (
      !this.ctx ||
      !this.sfxBus ||
      !this.noiseBuffer ||
      this.ctx.state !== 'running' ||
      this.settings.muted ||
      this.suspendReasons.size > 0
    ) {
      return;
    }
    const t0 = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(filterFreqStart, t0);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(80, filterFreqEnd),
      t0 + duration,
    );
    filter.Q.value = 1.6;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxBus);
    src.start(t0);
    src.stop(t0 + duration + 0.02);
  }

  // --- Tactile Arcade UI SFX ---

  public playUiHover(): void {
    const now = performance.now();
    if (now - this.lastUiHoverMs < 40) return;
    this.lastUiHoverMs = now;
    this.playToneOnBus(this.uiBus, 740, 980, 0.045, 'triangle', 0.14, 0, 0.04);
  }

  public playUiConfirm(): void {
    this.playToneOnBus(this.uiBus, 587.33, 659.25, 0.08, 'triangle', 0.24, 0, 0.01);
    this.playToneOnBus(this.uiBus, 880, 1174.66, 0.16, 'triangle', 0.28, 0.055, 0.01);
  }

  public playUiCancel(): void {
    this.playToneOnBus(this.uiBus, 440, 240, 0.1, 'triangle', 0.2, 0, 0.015);
  }

  public playUiToggle(): void {
    this.playToneOnBus(this.uiBus, 520, 780, 0.055, 'sine', 0.18, 0, 0.02);
  }

  // --- Gameplay & Race SFX ---

  public playDriftTierChime(tier: 1 | 2 | 3): void {
    const freq = tier === 1 ? 523.25 : tier === 2 ? 659.25 : 880;
    this.playTone(freq, freq * 1.12, 0.14, 'triangle', 0.22);
  }

  public playBoostWhoosh(strong = false): void {
    this.playNoiseBurst(strong ? 0.45 : 0.28, 420, strong ? 2400 : 1650, strong ? 0.34 : 0.24);
    this.playTone(strong ? 140 : 180, strong ? 420 : 340, 0.26, 'sawtooth', 0.16);
  }

  public playCountdownBeep(isGo: boolean): void {
    if (isGo) {
      this.playTone(880, 1046.5, 0.34, 'triangle', 0.32);
      this.playTone(440, 523.25, 0.34, 'sine', 0.2);
    } else {
      this.playTone(440, 440, 0.16, 'triangle', 0.24);
    }
  }

  public playLapChime(isFinalLap: boolean): void {
    if (isFinalLap) {
      this.playTone(587.33, 587.33, 0.11, 'triangle', 0.24, 0);
      this.playTone(739.99, 739.99, 0.11, 'triangle', 0.24, 0.1);
      this.playTone(880, 1174.66, 0.28, 'triangle', 0.28, 0.2);
    } else {
      this.playTone(523.25, 523.25, 0.1, 'triangle', 0.22, 0);
      this.playTone(659.25, 783.99, 0.2, 'triangle', 0.24, 0.1);
    }
  }

  public playFinishFanfare(won: boolean): void {
    const notes = won
      ? [523.25, 659.25, 783.99, 1046.5]
      : [440, 523.25, 659.25, 783.99];
    notes.forEach((n, idx) => {
      this.playTone(n, n, idx === 3 ? 0.45 : 0.13, 'triangle', 0.26, idx * 0.11);
    });
  }

  public playChampionshipFanfare(isChampion: boolean): void {
    const notes = isChampion
      ? [523.25, 659.25, 783.99, 1046.5, 987.77, 1046.5, 1318.51]
      : [440, 554.37, 659.25, 880, 783.99, 880];
    notes.forEach((n, idx) => {
      const isLast = idx === notes.length - 1;
      this.playTone(
        n,
        n,
        isLast ? 0.62 : 0.14,
        idx % 2 === 0 ? 'triangle' : 'sine',
        isLast ? 0.28 : 0.22,
        idx * 0.11,
      );
    });
  }

  public playOrbWarning(): void {
    const now = performance.now();
    if (now - this.lastOrbWarnMs < 750) return;
    this.lastOrbWarnMs = now;
    this.playTone(960, 820, 0.08, 'square', 0.12, 0);
  }

  public playWrongWayBeep(): void {
    const now = performance.now();
    if (now - this.lastWrongWayWarnMs < 1000) return;
    this.lastWrongWayWarnMs = now;
    this.playTone(540, 440, 0.11, 'triangle', 0.16, 0);
  }

  public playWrongWayRespawn(): void {
    this.playTone(330, 660, 0.18, 'triangle', 0.22, 0);
    this.playTone(660, 987.77, 0.22, 'sine', 0.2, 0.09);
  }

  public playSkillSfx(
    type:
      | 'dash'
      | 'orb_launch'
      | 'orb_hit'
      | 'mine_drop'
      | 'mine_hit'
      | 'shield_activate'
      | 'shield_block'
      | 'knockback'
      | 'phase_blink'
      | 'energy_pad',
  ): void {
    switch (type) {
      case 'dash':
        this.playBoostWhoosh(true);
        break;
      case 'phase_blink':
        this.playNoiseBurst(0.28, 2800, 620, 0.34);
        this.playTone(1480, 380, 0.14, 'sawtooth', 0.22, 0);
        this.playTone(2150, 3400, 0.08, 'triangle', 0.18, 0.035);
        break;
      case 'orb_launch':
        this.playTone(920, 320, 0.22, 'sawtooth', 0.22);
        break;
      case 'mine_drop':
        this.playTone(220, 140, 0.12, 'square', 0.18, 0);
        this.playTone(580, 580, 0.08, 'sine', 0.14, 0.08);
        break;
      case 'orb_hit':
      case 'mine_hit':
        this.playNoiseBurst(0.32, 900, 180, 0.36);
        this.playTone(180, 55, 0.3, 'sawtooth', 0.28);
        this.playTone(720, 240, 0.35, 'triangle', 0.18, 0.06);
        break;
      case 'shield_activate':
        this.playTone(260, 420, 0.26, 'sine', 0.22);
        this.playTone(390, 540, 0.26, 'triangle', 0.14, 0.03);
        break;
      case 'shield_block':
      case 'knockback':
        this.playNoiseBurst(0.28, 1200, 220, 0.32);
        this.playTone(140, 42, 0.32, 'sine', 0.34);
        break;
      case 'energy_pad':
        this.playTone(659.25, 659.25, 0.08, 'sine', 0.18, 0);
        this.playTone(987.77, 1318.5, 0.16, 'triangle', 0.22, 0.07);
        break;
    }
  }

  public dispose(): void {
    window.removeEventListener('pointerdown', this.unlockHandler);
    window.removeEventListener('keydown', this.unlockHandler);
    window.removeEventListener('keydown', this.keyMuteHandler);
    try {
      this.engineOscMain?.stop();
      this.engineOscSub?.stop();
      this.skidNoiseNode?.stop();
      void this.ctx?.close();
    } catch {
      // Ignore cleanup errors
    }
    void this.compressor;
  }
}

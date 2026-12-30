import { VehicleTelemetry } from '../types';

/**
 * Authentic Nissan Skyline GT-R RB26DETT 2.6L Inline-6 Twin-Turbo Web Audio Engine:
 *  - Routed through a warm master DynamicsCompressorNode (zero clipping, zero RX-7 shift beep)
 *  - Deep metallic inline-6 harmonic stack tuned to 6-cylinder firing intervals (0.5x sub-growl +
 *    1x, 1.5x, 2x, 3x firing harmonics -> soft saturation -> load-reactive resonant exhaust filter
 *    sweeping 240 Hz deep idle rumble up to a raw screaming 1,050 Hz inline-6 wail at 8,200 RPM)
 *  - Audible high-pitched twin-turbo whistle spooling smoothly past 3,600 RPM under throttle
 *  - Iconic blow-off valve flutter ("sututu") + 1-2 muted exhaust overrun crackles on gear shifts
 *    and throttle lift-off above 5,000 RPM
 *  - Smooth band-pass filtered tire squeal scaled strictly by lateral wheel slip
 *  - Automatically checks optional drop-in ${BASE_URL}audio/engine_loop.mp3 & tire_screech.mp3 first
 */
export class CarAudio {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;

  // RB26DETT Inline-6 Harmonic Stack
  private oscSub: OscillatorNode | null = null;
  private oscH1: OscillatorNode | null = null;
  private oscH15: OscillatorNode | null = null;
  private oscH2: OscillatorNode | null = null;
  private oscH3: OscillatorNode | null = null;
  private exhaustResonator: BiquadFilterNode | null = null;
  private exhaustLowPass: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  // Optional custom MP3 loop overrides
  private customEngineSource: AudioBufferSourceNode | null = null;
  private customEngineFilter: BiquadFilterNode | null = null;
  private customEngineGain: GainNode | null = null;
  private usingCustomEngine = false;

  // Twin-Turbo Spool Whistle (> 3,600 RPM)
  private oscTurbo: OscillatorNode | null = null;
  private turboGain: GainNode | null = null;

  // Smooth Tire Scrub / Squeal
  private noiseBuffer: AudioBuffer | null = null;
  private screechFilter: BiquadFilterNode | null = null;
  private screechGain: GainNode | null = null;
  private customScreechSource: AudioBufferSourceNode | null = null;
  private customScreechGain: GainNode | null = null;
  private usingCustomScreech = false;

  private isMuted = false;
  private initialized = false;
  private prevThrottle = 0;
  private prevGear = 1;
  private bovCooldown = 0;
  private activeOneShotVoices = 0;
  private readonly maxOneShotVoices = 2;
  private readonly masterVolume = 0.64;

  public init(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    // Warm master DynamicsCompressorNode (prevents harsh clipping & glues inline-6 + turbo + tires)
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.knee.value = 18;
    compressor.ratio.value = 4.0;
    compressor.attack.value = 0.008;
    compressor.release.value = 0.14;
    compressor.connect(ctx.destination);
    this.compressor = compressor;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.isMuted ? 0.0 : this.masterVolume;
    this.masterGain.connect(this.compressor);

    // 2-second soft pink noise buffer for BOV flutter, overrun crackles & smooth tire squeal
    const sampleRate = ctx.sampleRate;
    const length = sampleRate * 2;
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const channel = buffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.96300 * b1 + white * 0.2965164;
      b2 = 0.57000 * b2 + white * 1.0526913;
      channel[i] = (b0 + b1 + b2 + white * 0.14) * 0.16;
    }
    this.noiseBuffer = buffer;

    // 1. RB26DETT 2.6L Inline-6 Metallic Harmonic Stack
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = i / 128 - 1;
      curve[i] = Math.tanh(x * 1.65);
    }
    shaper.curve = curve;

    // Load-reactive resonant exhaust bandpass sweeping 240 Hz deep idle rumble -> 1,050 Hz inline-6 wail
    this.exhaustResonator = ctx.createBiquadFilter();
    this.exhaustResonator.type = 'peaking';
    this.exhaustResonator.frequency.value = 240;
    this.exhaustResonator.Q.value = 1.65;
    this.exhaustResonator.gain.value = 7.5;

    this.exhaustLowPass = ctx.createBiquadFilter();
    this.exhaustLowPass.type = 'lowpass';
    this.exhaustLowPass.frequency.value = 820;
    this.exhaustLowPass.Q.value = 0.85;

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0.18;

    // 6-cylinder firing intervals: 0.5x crank rumble, 1x firing fundamental, 1.5x metallic I6 ring, 2x & 3x top wail
    this.oscSub = ctx.createOscillator();
    this.oscSub.type = 'triangle';
    this.oscH1 = ctx.createOscillator();
    this.oscH1.type = 'sawtooth';
    this.oscH15 = ctx.createOscillator();
    this.oscH15.type = 'triangle';
    this.oscH2 = ctx.createOscillator();
    this.oscH2.type = 'sawtooth';
    this.oscH3 = ctx.createOscillator();
    this.oscH3.type = 'sine';

    const gSub = ctx.createGain(); gSub.gain.value = 0.34;
    const g1 = ctx.createGain(); g1.gain.value = 0.42;
    const g15 = ctx.createGain(); g15.gain.value = 0.24;
    const g2 = ctx.createGain(); g2.gain.value = 0.20;
    const g3 = ctx.createGain(); g3.gain.value = 0.14;

    this.oscSub.connect(gSub); gSub.connect(shaper);
    this.oscH1.connect(g1); g1.connect(shaper);
    this.oscH15.connect(g15); g15.connect(shaper);
    this.oscH2.connect(g2); g2.connect(shaper);
    this.oscH3.connect(g3); g3.connect(shaper);

    shaper.connect(this.exhaustResonator);
    this.exhaustResonator.connect(this.exhaustLowPass);
    this.exhaustLowPass.connect(this.engineGain);
    this.engineGain.connect(this.masterGain);

    this.oscSub.start();
    this.oscH1.start();
    this.oscH15.start();
    this.oscH2.start();
    this.oscH3.start();

    // 2. Twin-Turbo Spool Whistle (> 3,600 RPM under throttle)
    this.oscTurbo = ctx.createOscillator();
    this.oscTurbo.type = 'sine';
    this.oscTurbo.frequency.value = 2200;

    const turboFilter = ctx.createBiquadFilter();
    turboFilter.type = 'bandpass';
    turboFilter.frequency.value = 3400;
    turboFilter.Q.value = 2.6;

    this.turboGain = ctx.createGain();
    this.turboGain.gain.value = 0.0;

    this.oscTurbo.connect(turboFilter);
    turboFilter.connect(this.turboGain);
    this.turboGain.connect(this.masterGain);
    this.oscTurbo.start();

    // 3. Smooth Band-Pass Filtered Tire Squeal (driven strictly by real lateral wheel slip)
    const screechSrc = ctx.createBufferSource();
    screechSrc.buffer = this.noiseBuffer;
    screechSrc.loop = true;

    this.screechFilter = ctx.createBiquadFilter();
    this.screechFilter.type = 'bandpass';
    this.screechFilter.frequency.value = 920;
    this.screechFilter.Q.value = 4.6;

    this.screechGain = ctx.createGain();
    this.screechGain.gain.value = 0.0;

    screechSrc.connect(this.screechFilter);
    this.screechFilter.connect(this.screechGain);
    this.screechGain.connect(this.masterGain);
    screechSrc.start();

    this.initialized = true;
    void this.tryLoadCustomAudioLoops(ctx);
  }

  private async fetchAndDecodeAudio(ctx: AudioContext, url: string): Promise<AudioBuffer | null> {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('text/html')) return null;
      const arrBuf = await res.arrayBuffer();
      if (arrBuf.byteLength < 256) return null;
      return await ctx.decodeAudioData(arrBuf);
    } catch {
      return null;
    }
  }

  private async tryLoadCustomAudioLoops(ctx: AudioContext): Promise<void> {
    if (!this.masterGain) return;
    const base = import.meta.env.BASE_URL;

    const [engineBuf, screechBuf] = await Promise.all([
      this.fetchAndDecodeAudio(ctx, `${base}audio/engine_loop.mp3`),
      this.fetchAndDecodeAudio(ctx, `${base}audio/tire_screech.mp3`),
    ]);

    if (engineBuf && this.masterGain) {
      const src = ctx.createBufferSource();
      src.buffer = engineBuf;
      src.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1900;
      filter.Q.value = 0.7;

      const gain = ctx.createGain();
      gain.gain.value = 0.0;

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      src.start();

      this.customEngineSource = src;
      this.customEngineFilter = filter;
      this.customEngineGain = gain;
      this.usingCustomEngine = true;

      if (this.engineGain) {
        this.engineGain.gain.setTargetAtTime(0.0, ctx.currentTime, 0.08);
      }
    }

    if (screechBuf && this.masterGain) {
      const src = ctx.createBufferSource();
      src.buffer = screechBuf;
      src.loop = true;

      const gain = ctx.createGain();
      gain.gain.value = 0.0;

      src.connect(gain);
      gain.connect(this.masterGain);
      src.start();

      this.customScreechSource = src;
      this.customScreechGain = gain;
      this.usingCustomScreech = true;

      if (this.screechGain) {
        this.screechGain.gain.setTargetAtTime(0.0, ctx.currentTime, 0.05);
      }
    }
  }

  /**
   * Iconic RB26DETT Twin-Turbo Blow-Off Valve Flutter ("sututu") + 1 muted exhaust overrun crackle.
   * Strictly caps simultaneous one-shot voices to 2, enforces >= 0.45 s cooldown, and guarantees
   * every AudioBufferSourceNode, BiquadFilterNode, and GainNode disconnects cleanly on `ended`.
   */
  private triggerBovAndOverrun(boostAmount: number, isGearShift: boolean): void {
    if (
      !this.ctx ||
      !this.masterGain ||
      !this.noiseBuffer ||
      this.isMuted ||
      this.activeOneShotVoices >= this.maxOneShotVoices
    ) {
      return;
    }

    const now = this.ctx.currentTime;

    // 1. Crisp RB26 Twin-Turbo BOV Flutter ("sututu")
    this.activeOneShotVoices++;
    const bovSrc = this.ctx.createBufferSource();
    bovSrc.buffer = this.noiseBuffer;

    const bovBp = this.ctx.createBiquadFilter();
    bovBp.type = 'bandpass';
    bovBp.frequency.setValueAtTime(2450, now);
    bovBp.frequency.exponentialRampToValueAtTime(1120, now + 0.34);
    bovBp.Q.value = 4.0;

    const bovEnv = this.ctx.createGain();
    bovEnv.gain.setValueAtTime(0.0001, now);
    const peak = Math.min(0.22, 0.09 + boostAmount * 0.085);
    const pulses: [number, number][] = [
      [0.008, peak],
      [0.068, peak * 0.20],
      [0.112, peak * 0.74],
      [0.172, peak * 0.16],
      [0.215, peak * 0.45],
      [0.285, peak * 0.12],
      [0.360, 0.0001],
    ];
    for (const [dtOff, amp] of pulses) {
      bovEnv.gain.linearRampToValueAtTime(amp, now + dtOff);
    }

    bovSrc.connect(bovBp);
    bovBp.connect(bovEnv);
    bovEnv.connect(this.masterGain);
    bovSrc.onended = () => {
      try {
        bovSrc.disconnect();
        bovBp.disconnect();
        bovEnv.disconnect();
      } catch {
        // Already disconnected
      }
      this.activeOneShotVoices = Math.max(0, this.activeOneShotVoices - 1);
    };
    bovSrc.start(now);
    bovSrc.stop(now + 0.38);

    // 2. Single Muted Exhaust Overrun Crackle (only if voice cap allows!)
    if (!isGearShift && this.activeOneShotVoices < this.maxOneShotVoices) {
      this.activeOneShotVoices++;
      const t0 = now + 0.055;
      const popSrc = this.ctx.createBufferSource();
      popSrc.buffer = this.noiseBuffer;

      const popBp = this.ctx.createBiquadFilter();
      popBp.type = 'bandpass';
      popBp.frequency.setValueAtTime(240 + Math.random() * 140, t0);
      popBp.Q.value = 1.7;

      const popEnv = this.ctx.createGain();
      popEnv.gain.setValueAtTime(0.0001, t0);
      popEnv.gain.linearRampToValueAtTime(0.14, t0 + 0.008);
      popEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.075);

      popSrc.connect(popBp);
      popBp.connect(popEnv);
      popEnv.connect(this.masterGain);
      popSrc.onended = () => {
        try {
          popSrc.disconnect();
          popBp.disconnect();
          popEnv.disconnect();
        } catch {
          // Already disconnected
        }
        this.activeOneShotVoices = Math.max(0, this.activeOneShotVoices - 1);
      };
      popSrc.start(t0);
      popSrc.stop(t0 + 0.09);
    }
  }

  public toggleMute(): boolean {
    this.isMuted = !this.isMuted;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(
        this.isMuted ? 0.0 : this.masterVolume,
        this.ctx.currentTime,
        0.04
      );
    }
    return this.isMuted;
  }

  public getMuted(): boolean {
    return this.isMuted;
  }

  public update(dt: number, telemetry: VehicleTelemetry, _isWetRoad: boolean): void {
    if (!this.initialized || !this.ctx) return;

    const now = this.ctx.currentTime;
    this.bovCooldown = Math.max(0, this.bovCooldown - dt);

    const rpm = telemetry.rpm;
    const rpmNorm = Math.min(1, Math.max(0, (rpm - 900) / (telemetry.maxRpm - 900)));

    // 1. RB26DETT Inline-6 Engine Note (custom MP3 override OR procedural 6-cylinder harmonic synth)
    if (
      this.usingCustomEngine &&
      this.customEngineSource &&
      this.customEngineGain &&
      this.customEngineFilter
    ) {
      const pitchRate = 0.48 + rpmNorm * 1.68;
      this.customEngineSource.playbackRate.setTargetAtTime(pitchRate, now, 0.03);
      this.customEngineFilter.frequency.setTargetAtTime(
        620 + rpmNorm * 2500 + telemetry.throttle * 2600,
        now,
        0.04
      );
      const vol = 0.24 + rpmNorm * 0.25 + telemetry.throttle * 0.20;
      this.customEngineGain.gain.setTargetAtTime(vol, now, 0.04);
    } else if (
      this.oscSub &&
      this.oscH1 &&
      this.oscH15 &&
      this.oscH2 &&
      this.oscH3 &&
      this.exhaustResonator &&
      this.exhaustLowPass &&
      this.engineGain
    ) {
      // 4-stroke inline-6 firing fundamental: 3 combustion events per crank revolution
      const f0 = Math.max(38, (rpm / 60) * 3.0);
      this.oscSub.frequency.setTargetAtTime(f0 * 0.5, now, 0.022);
      this.oscH1.frequency.setTargetAtTime(f0, now, 0.022);
      this.oscH15.frequency.setTargetAtTime(f0 * 1.5, now, 0.022);
      this.oscH2.frequency.setTargetAtTime(f0 * 2.0, now, 0.022);
      this.oscH3.frequency.setTargetAtTime(f0 * 3.0, now, 0.022);

      // Load-reactive exhaust resonance: 240 Hz deep idle rumble -> 1,050 Hz raw screaming inline-6 wail at 8,200 RPM
      const exhaustFreq = 240 + rpmNorm * 650 + telemetry.throttle * 160;
      this.exhaustResonator.frequency.setTargetAtTime(exhaustFreq, now, 0.035);
      this.exhaustLowPass.frequency.setTargetAtTime(
        560 + rpmNorm * 1680 + telemetry.throttle * 680,
        now,
        0.04
      );

      const engVol = 0.14 + rpmNorm * 0.15 + telemetry.throttle * 0.11;
      this.engineGain.gain.setTargetAtTime(engVol, now, 0.03);
    }

    // 2. High-Pitched Twin-Turbo Spool Whistle (smoothly audible past 3,600 RPM under throttle)
    const posBoost = Math.max(0, telemetry.boostBar);
    if (this.oscTurbo && this.turboGain) {
      const turboMask = Math.max(0, Math.min(1, (rpm - 3600) / 1400));
      const whistleFreq = 2100 + turboMask * 1750 + posBoost * 850;
      this.oscTurbo.frequency.setTargetAtTime(whistleFreq, now, 0.045);
      this.turboGain.gain.setTargetAtTime(
        Math.min(0.042, turboMask * posBoost * telemetry.throttle * 0.036),
        now,
        0.05
      );
    }

    // 3. BOV Flutter ("sututu") + Overrun Crackle on Gear Shifts & Throttle Lift-Off > 5,000 RPM (>= 0.45 s cooldown)
    const gearChangedUp =
      telemetry.gear > this.prevGear && this.prevGear >= 1 && rpm > 4800 && posBoost > 0.25;
    const throttleLift =
      this.prevThrottle > 0.52 && telemetry.throttle < 0.16 && rpm > 5000 && posBoost > 0.15;

    if ((gearChangedUp || throttleLift) && this.bovCooldown <= 0) {
      this.triggerBovAndOverrun(posBoost, gearChangedUp);
      this.bovCooldown = 0.48;
    }
    this.prevThrottle = telemetry.throttle;
    this.prevGear = telemetry.gear;

    // 4. Smooth Band-Pass Filtered Tire Squeal (scaled strictly by real lateral wheel slip)
    const groundedFactor = telemetry.wheelContactCount > 0 ? 1 : 0;
    const slipActive = Math.max(0, telemetry.lateralSlip - 0.24) * groundedFactor;

    if (this.usingCustomScreech && this.customScreechSource && this.customScreechGain) {
      const screechRate = 0.82 + Math.min(1.2, telemetry.lateralSlip) * 0.45;
      this.customScreechSource.playbackRate.setTargetAtTime(screechRate, now, 0.04);
      this.customScreechGain.gain.setTargetAtTime(Math.min(0.36, slipActive * 0.42), now, 0.05);
    } else if (this.screechFilter && this.screechGain) {
      const squealVol = Math.min(0.14, slipActive * 0.18);
      const squealFreq = 780 + Math.min(1.2, telemetry.lateralSlip) * 340;
      this.screechFilter.frequency.setTargetAtTime(squealFreq, now, 0.045);
      this.screechGain.gain.setTargetAtTime(squealVol, now, 0.045);
    }
  }
}

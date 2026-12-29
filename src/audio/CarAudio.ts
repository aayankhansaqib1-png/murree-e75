import { VehicleTelemetry } from '../types';

/**
 * Authentic 13B-REW Sequential Twin-Turbo Rotary Web Audio Engine
 * Routed through a master DynamicsCompressorNode for warm, musical output with zero clipping:
 *  - Idle (900-1,300 RPM): subtle rhythmic rotary "brap-brap" pulse (gentle LFO AM fading above 1,800 RPM)
 *  - Rev & Load (2,000-8,500 RPM): silky high-revving 13B rotary scream (1x, 1.5x, 2x, 3x harmonics
 *    -> soft tanh saturation -> resonant exhaust bandpass sweeping 360 Hz -> 1,180 Hz)
 *  - Iconic RX-7 Redline Shift Warning Beep: crisp cockpit piezo chime above 7,800 RPM
 *  - Sequential Twin-Turbo spool whistle (> 4,200 RPM) + BOV flutter ("sututu") + 2-3 muted overrun pops
 *    on sharp throttle lift above 5,500 RPM
 *  - Smooth band-pass filtered tire squeal scaled strictly by lateral wheel slip (no harsh static hiss)
 *  - Automatically checks Vite-safe ${BASE_URL}audio/engine_loop.mp3 & tire_screech.mp3 first if provided
 */
export class CarAudio {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;

  // 13B-REW Harmonic Rotary Stack
  private oscH1: OscillatorNode | null = null;
  private oscH15: OscillatorNode | null = null;
  private oscH2: OscillatorNode | null = null;
  private oscH3: OscillatorNode | null = null;
  private exhaustBandpass: BiquadFilterNode | null = null;
  private exhaustWarmthLP: BiquadFilterNode | null = null;
  private brapLfo: OscillatorNode | null = null;
  private brapLfoDepth: GainNode | null = null;
  private brapGain: GainNode | null = null;
  private rotaryGain: GainNode | null = null;

  // Optional custom MP3 loop overrides
  private customEngineSource: AudioBufferSourceNode | null = null;
  private customEngineFilter: BiquadFilterNode | null = null;
  private customEngineGain: GainNode | null = null;
  private usingCustomEngine = false;

  // Sequential Twin-Turbo Whistle
  private oscTurbo: OscillatorNode | null = null;
  private turboGain: GainNode | null = null;

  // Iconic RX-7 FD3S Cockpit Redline Shift Piezo Beep (> 7,800 RPM)
  private beepOsc: OscillatorNode | null = null;
  private beepGain: GainNode | null = null;

  // Tire Scrub / Squeal (smooth band-pass scaled strictly by lateral wheel slip)
  private noiseBuffer: AudioBuffer | null = null;
  private screechFilter: BiquadFilterNode | null = null;
  private screechGain: GainNode | null = null;
  private customScreechSource: AudioBufferSourceNode | null = null;
  private customScreechGain: GainNode | null = null;
  private usingCustomScreech = false;

  private isMuted = false;
  private initialized = false;
  private prevThrottle = 0;
  private liftoffCooldown = 0;
  private readonly masterVolume = 0.62;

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

    // Master DynamicsCompressorNode prevents harsh clipping and glues engine + turbo + tire layers warmly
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

    // 2-second soft pink noise buffer for BOV flutter, exhaust overrun pops & smooth tire squeal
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

    // 1. 13B-REW Rotary Engine Harmonic Stack (1x, 1.5x, 2x, 3x)
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = i / 128 - 1;
      curve[i] = Math.tanh(x * 1.45);
    }
    shaper.curve = curve;

    // Resonant exhaust bandpass sweeping 360 Hz -> 1,180 Hz with RPM & throttle load
    this.exhaustBandpass = ctx.createBiquadFilter();
    this.exhaustBandpass.type = 'bandpass';
    this.exhaustBandpass.frequency.value = 360;
    this.exhaustBandpass.Q.value = 1.15;

    // Gentle low-pass keeps the scream silky & eliminates digital fizz
    this.exhaustWarmthLP = ctx.createBiquadFilter();
    this.exhaustWarmthLP.type = 'lowpass';
    this.exhaustWarmthLP.frequency.value = 1550;
    this.exhaustWarmthLP.Q.value = 0.65;

    // Idle rhythmic rotary "brap-brap" LFO modulation node (active 900-1,800 RPM)
    this.brapGain = ctx.createGain();
    this.brapGain.gain.value = 1.0;

    this.brapLfo = ctx.createOscillator();
    this.brapLfo.type = 'sine';
    this.brapLfo.frequency.value = 5.8;

    this.brapLfoDepth = ctx.createGain();
    this.brapLfoDepth.gain.value = 0.28;
    this.brapLfo.connect(this.brapLfoDepth);
    this.brapLfoDepth.connect(this.brapGain.gain);
    this.brapLfo.start();

    this.rotaryGain = ctx.createGain();
    this.rotaryGain.gain.value = 0.16;

    this.oscH1 = ctx.createOscillator();
    this.oscH1.type = 'triangle';
    this.oscH15 = ctx.createOscillator();
    this.oscH15.type = 'sine';
    this.oscH2 = ctx.createOscillator();
    this.oscH2.type = 'sawtooth';
    this.oscH3 = ctx.createOscillator();
    this.oscH3.type = 'triangle';

    const g1 = ctx.createGain(); g1.gain.value = 0.46;
    const g15 = ctx.createGain(); g15.gain.value = 0.20;
    const g2 = ctx.createGain(); g2.gain.value = 0.24;
    const g3 = ctx.createGain(); g3.gain.value = 0.14;

    this.oscH1.connect(g1); g1.connect(shaper);
    this.oscH15.connect(g15); g15.connect(shaper);
    this.oscH2.connect(g2); g2.connect(shaper);
    this.oscH3.connect(g3); g3.connect(shaper);

    shaper.connect(this.exhaustBandpass);
    this.exhaustBandpass.connect(this.exhaustWarmthLP);
    this.exhaustWarmthLP.connect(this.brapGain);
    this.brapGain.connect(this.rotaryGain);
    this.rotaryGain.connect(this.masterGain);

    this.oscH1.start();
    this.oscH15.start();
    this.oscH2.start();
    this.oscH3.start();

    // 2. Sequential Twin-Turbo Whistle (builds past 4,200 RPM under throttle)
    this.oscTurbo = ctx.createOscillator();
    this.oscTurbo.type = 'sine';
    this.oscTurbo.frequency.value = 2100;

    const turboFilter = ctx.createBiquadFilter();
    turboFilter.type = 'bandpass';
    turboFilter.frequency.value = 3200;
    turboFilter.Q.value = 2.4;

    this.turboGain = ctx.createGain();
    this.turboGain.gain.value = 0.0;

    this.oscTurbo.connect(turboFilter);
    turboFilter.connect(this.turboGain);
    this.turboGain.connect(this.masterGain);
    this.oscTurbo.start();

    // 3. Iconic RX-7 FD3S Cockpit Redline Shift Piezo Chime (> 7,800 RPM)
    this.beepOsc = ctx.createOscillator();
    this.beepOsc.type = 'sine';
    this.beepOsc.frequency.value = 2860;

    this.beepGain = ctx.createGain();
    this.beepGain.gain.value = 0.0;

    this.beepOsc.connect(this.beepGain);
    this.beepGain.connect(this.masterGain);
    this.beepOsc.start();

    // 4. Smooth Band-Pass Filtered Tire Squeal (scaled strictly by lateral slip)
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

    // Optional drop-in custom audio loop override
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
      filter.frequency.value = 1800;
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

      if (this.rotaryGain) {
        this.rotaryGain.gain.setTargetAtTime(0.0, ctx.currentTime, 0.08);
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
   * Triggers sequential twin-turbo BOV flutter ("sututu") + 2-3 muted exhaust overrun pops on lift-off > 5,500 RPM.
   */
  private triggerLiftOffEvents(boostAmount: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.isMuted) return;
    const now = this.ctx.currentTime;

    // 1. Crisp BOV Flutter ("sututu")
    const bovSrc = this.ctx.createBufferSource();
    bovSrc.buffer = this.noiseBuffer;

    const bovBp = this.ctx.createBiquadFilter();
    bovBp.type = 'bandpass';
    bovBp.frequency.setValueAtTime(2200, now);
    bovBp.frequency.exponentialRampToValueAtTime(1080, now + 0.36);
    bovBp.Q.value = 3.5;

    const bovEnv = this.ctx.createGain();
    bovEnv.gain.setValueAtTime(0.0001, now);
    const peak = Math.min(0.18, 0.08 + boostAmount * 0.08);
    const pulses: [number, number][] = [
      [0.01, peak],
      [0.075, peak * 0.22],
      [0.12, peak * 0.72],
      [0.185, peak * 0.16],
      [0.23, peak * 0.44],
      [0.30, peak * 0.12],
      [0.38, 0.0001],
    ];
    for (const [dtOff, amp] of pulses) {
      bovEnv.gain.linearRampToValueAtTime(amp, now + dtOff);
    }

    bovSrc.connect(bovBp);
    bovBp.connect(bovEnv);
    bovEnv.connect(this.masterGain);
    bovSrc.start(now);
    bovSrc.stop(now + 0.42);

    // 2. 2-3 Muted Rotary Exhaust Overrun Pops
    const popCount = Math.random() > 0.4 ? 3 : 2;
    for (let i = 0; i < popCount; i++) {
      const t0 = now + 0.06 + i * (0.095 + Math.random() * 0.06);
      const popSrc = this.ctx.createBufferSource();
      popSrc.buffer = this.noiseBuffer;

      const popLp = this.ctx.createBiquadFilter();
      popLp.type = 'bandpass';
      popLp.frequency.setValueAtTime(260 + Math.random() * 140, t0);
      popLp.Q.value = 1.6;

      const popEnv = this.ctx.createGain();
      popEnv.gain.setValueAtTime(0.0001, t0);
      popEnv.gain.linearRampToValueAtTime(0.14 - i * 0.03, t0 + 0.009);
      popEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.085);

      popSrc.connect(popLp);
      popLp.connect(popEnv);
      popEnv.connect(this.masterGain);
      popSrc.start(t0);
      popSrc.stop(t0 + 0.10);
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
    this.liftoffCooldown = Math.max(0, this.liftoffCooldown - dt);

    const rpm = telemetry.rpm;
    const rpmNorm = Math.min(1, Math.max(0, (rpm - 950) / (telemetry.maxRpm - 950)));

    // 1. Engine Audio (Custom loop override OR 13B-REW rotary synth)
    if (
      this.usingCustomEngine &&
      this.customEngineSource &&
      this.customEngineGain &&
      this.customEngineFilter
    ) {
      const pitchRate = 0.50 + rpmNorm * 1.65;
      this.customEngineSource.playbackRate.setTargetAtTime(pitchRate, now, 0.03);
      this.customEngineFilter.frequency.setTargetAtTime(
        650 + rpmNorm * 2400 + telemetry.throttle * 2600,
        now,
        0.04
      );
      const vol = 0.24 + rpmNorm * 0.24 + telemetry.throttle * 0.20;
      this.customEngineGain.gain.setTargetAtTime(vol, now, 0.04);
    } else if (
      this.oscH1 &&
      this.oscH15 &&
      this.oscH2 &&
      this.oscH3 &&
      this.exhaustBandpass &&
      this.exhaustWarmthLP &&
      this.brapLfo &&
      this.brapLfoDepth &&
      this.rotaryGain
    ) {
      // 13B 2-rotor firing fundamental: 2 combustion pulses per eccentric shaft revolution
      const f0 = Math.max(32, (rpm / 60) * 2.0);
      this.oscH1.frequency.setTargetAtTime(f0, now, 0.022);
      this.oscH15.frequency.setTargetAtTime(f0 * 1.5, now, 0.022);
      this.oscH2.frequency.setTargetAtTime(f0 * 2.0, now, 0.022);
      this.oscH3.frequency.setTargetAtTime(f0 * 3.0, now, 0.022);

      // Resonant exhaust bandpass sweeps cleanly 360 Hz -> 1,180 Hz with RPM & throttle load
      const bpFreq = 360 + rpmNorm * 580 + telemetry.throttle * 240;
      this.exhaustBandpass.frequency.setTargetAtTime(bpFreq, now, 0.04);
      this.exhaustWarmthLP.frequency.setTargetAtTime(1050 + rpmNorm * 1450 + telemetry.throttle * 450, now, 0.045);

      // Subtle rhythmic rotary "brap-brap" idle pulse fading cleanly out above 1,800 RPM
      const idleMask = Math.max(0, 1 - (rpm - 1250) / 550);
      this.brapLfo.frequency.setTargetAtTime(5.4 + Math.max(0, rpm - 950) * 0.0025, now, 0.05);
      this.brapLfoDepth.gain.setTargetAtTime(idleMask * 0.30, now, 0.06);

      const engVol = 0.14 + rpmNorm * 0.14 + telemetry.throttle * 0.10;
      this.rotaryGain.gain.setTargetAtTime(engVol, now, 0.035);
    }

    // 2. Sequential Twin-Turbo Whistle (> 4,200 RPM under throttle)
    const posBoost = Math.max(0, telemetry.boostBar);
    if (this.oscTurbo && this.turboGain) {
      const turboMask = Math.max(0, Math.min(1, (rpm - 4200) / 1400));
      const whistleFreq = 1950 + turboMask * 1650 + posBoost * 950;
      this.oscTurbo.frequency.setTargetAtTime(whistleFreq, now, 0.05);
      this.turboGain.gain.setTargetAtTime(
        Math.min(0.036, turboMask * posBoost * telemetry.throttle * 0.034),
        now,
        0.055
      );
    }

    // 3. Iconic RX-7 Cockpit Redline Shift Warning Beep (> 7,800 RPM)
    if (this.beepGain) {
      const beepActive = rpm >= 7800 && telemetry.gear >= 1;
      this.beepGain.gain.setTargetAtTime(beepActive ? 0.038 : 0.0, now, 0.015);
    }

    // 4. BOV Flutter ("sututu") + 2-3 Muted Overrun Pops on sharp throttle lift > 5,500 RPM
    if (
      this.prevThrottle > 0.55 &&
      telemetry.throttle < 0.16 &&
      rpm > 5500 &&
      this.liftoffCooldown <= 0
    ) {
      this.triggerLiftOffEvents(posBoost);
      this.liftoffCooldown = 0.52;
    }
    this.prevThrottle = telemetry.throttle;

    // 5. Smooth Band-Pass Filtered Tire Squeal (scaled strictly by lateral wheel slip — zero static hiss)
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

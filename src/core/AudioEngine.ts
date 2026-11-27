import type { ActiveTopState, FinishType } from '../types';

interface SpinVoice {
  osc1: OscillatorNode;
  osc2: OscillatorNode;
  lfo: OscillatorNode;
  lfoGain: GainNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  panner: StereoPannerNode;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private sfxGain: GainNode | null = null;
  private bgmGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private spinVoices: Partial<Record<1 | 2, SpinVoice>> = {};

  // Dynamic Procedural BGM Scheduler
  private bgmRunning = false;
  private bgmTimer: number | null = null;
  private bgmStep = 0;
  private bgmNextNoteTime = 0;
  private bgmIntensity = 0; // 0 = calm/normal, 1 = hype/low-HP/deciding round

  private sfxVolume = 0.78;
  private bgmVolume = 0.42;
  private sfxMuted = false;
  private bgmMuted = false;

  public configure(sfxVol: number, bgmVol: number, sfxMuted: boolean, bgmMuted: boolean): void {
    this.sfxVolume = sfxVol;
    this.bgmVolume = bgmVol;
    this.sfxMuted = sfxMuted;
    this.bgmMuted = bgmMuted;
    this.applyVolumes();
  }

  public unlock(): void {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -10;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 6;
      this.compressor.attack.value = 0.004;
      this.compressor.release.value = 0.14;
      this.compressor.connect(this.ctx.destination);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.connect(this.compressor);

      this.bgmGain = this.ctx.createGain();
      this.bgmGain.connect(this.compressor);

      this.noiseBuffer = this.createNoiseBuffer(this.ctx);
      this.applyVolumes();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private applyVolumes(): void {
    if (!this.ctx || !this.sfxGain || !this.bgmGain) return;
    const t = this.ctx.currentTime;
    this.sfxGain.gain.setTargetAtTime(this.sfxMuted ? 0 : this.sfxVolume, t, 0.03);
    this.bgmGain.gain.setTargetAtTime(this.bgmMuted ? 0 : this.bgmVolume, t, 0.05);
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const len = ctx.sampleRate * 1.2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  // ==================== DUAL 3D STEREO SPIN VOICES ====================

  public startSpinVoices(): void {
    this.unlock();
    if (!this.ctx || !this.sfxGain) return;
    this.stopSpinVoices();

    for (const p of [1, 2] as const) {
      const t = this.ctx.currentTime;
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const lfo = this.ctx.createOscillator();
      const lfoGain = this.ctx.createGain();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();
      const panner = this.ctx.createStereoPanner();

      osc1.type = 'triangle';
      osc2.type = 'sawtooth';
      // Start at clean spin base frequency (eliminates 440Hz chirp bug!)
      osc1.frequency.setValueAtTime(620, t);
      osc2.frequency.setValueAtTime(626, t);

      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(14, t);
      lfoGain.gain.setValueAtTime(18, t);

      lfo.connect(lfoGain);
      lfoGain.connect(osc1.frequency);
      lfoGain.connect(osc2.frequency);

      filter.type = 'bandpass';
      filter.Q.value = 4.2;
      filter.frequency.setValueAtTime(980, t);

      gain.gain.setValueAtTime(0, t);
      panner.pan.setValueAtTime(p === 1 ? -0.45 : 0.45, t);

      osc1.connect(filter);
      osc2.connect(filter);
      filter.connect(gain);
      gain.connect(panner);
      panner.connect(this.sfxGain);

      osc1.start(t);
      osc2.start(t);
      lfo.start(t);

      this.spinVoices[p] = { osc1, osc2, lfo, lfoGain, filter, gain, panner };
    }
  }

  public updateSpinVoices(top1: ActiveTopState | null, top2: ActiveTopState | null): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const tops: Array<[1 | 2, ActiveTopState | null]> = [
      [1, top1],
      [2, top2],
    ];

    for (const [p, top] of tops) {
      const voice = this.spinVoices[p];
      if (!voice) continue;
      if (!top || !top.alive || top.rpm < 20) {
        voice.gain.gain.setTargetAtTime(0, t, 0.08);
        continue;
      }

      const norm = Math.min(1.15, top.rpm / 9000);
      const baseFreq = 190 + norm * 880 + (top.xDashTime > 0 ? 480 : 0);
      const wobbleRate = 6 + (1 - Math.min(1, norm)) * 18 + norm * 10;
      const wobbleDepth = 10 + (1 - Math.min(1, norm)) * 42;
      const vol = Math.min(0.11, 0.025 + norm * 0.075 + (top.xDashTime > 0 ? 0.03 : 0));
      const pan = Math.max(-0.85, Math.min(0.85, top.x / 20));

      voice.osc1.frequency.setTargetAtTime(baseFreq, t, 0.05);
      voice.osc2.frequency.setTargetAtTime(baseFreq * (top.spinDir === -1 ? 1.018 : 1.01), t, 0.05);
      voice.filter.frequency.setTargetAtTime(baseFreq * 1.55, t, 0.05);
      voice.lfo.frequency.setTargetAtTime(wobbleRate, t, 0.05);
      voice.lfoGain.gain.setTargetAtTime(wobbleDepth, t, 0.05);
      voice.gain.gain.setTargetAtTime(vol, t, 0.06);
      voice.panner.pan.setTargetAtTime(pan, t, 0.05);
    }
  }

  public stopSpinVoices(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const p of [1, 2] as const) {
      const v = this.spinVoices[p];
      if (!v) continue;
      v.gain.gain.setTargetAtTime(0, t, 0.08);
      setTimeout(() => {
        try {
          v.osc1.stop();
          v.osc2.stop();
          v.lfo.stop();
          v.osc1.disconnect();
          v.osc2.disconnect();
          v.lfo.disconnect();
        } catch {
          // already stopped
        }
      }, 240);
      delete this.spinVoices[p];
    }
  }

  // ==================== MODAL / FM METALLIC CLASH & EVENT SFX ====================

  public playMetalClash(impact: number, panX: number, isCrit: boolean, isXDash: boolean): void {
    if (!this.ctx || !this.sfxGain) return;
    const t = this.ctx.currentTime;
    const strength = Math.min(1, Math.max(0.22, impact / 72));
    const panner = this.ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-0.85, Math.min(0.85, panX / 20)), t);
    panner.connect(this.sfxGain);

    // 1. Inharmonic modal metallic bell partials (authentic Beyblade steel ring!)
    const baseF = (isCrit ? 1150 : 880) + Math.random() * 240;
    const ratios = [1.0, 1.41, 2.38, 3.17, 4.65];
    ratios.forEach((ratio, idx) => {
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = idx < 2 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(baseF * ratio, t);
      osc.frequency.exponentialRampToValueAtTime(baseF * ratio * 0.94, t + 0.22 + idx * 0.02);

      const amp = (strength * 0.24) / (idx * 0.65 + 1);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(amp, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + (isCrit ? 0.36 : 0.22));

      osc.connect(g);
      g.connect(panner);
      osc.start(t);
      osc.stop(t + 0.38);
    });

    // 2. High-frequency spark scrape noise transient
    if (this.noiseBuffer) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(isXDash ? 4200 : 3200, t);
      bp.Q.value = 1.8;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(strength * 0.35, t);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      noise.connect(bp);
      bp.connect(ng);
      ng.connect(panner);
      noise.start(t);
      noise.stop(t + 0.14);
    }

    // 3. Punchy Sub-Bass Impact Drop (gives Crits & X-Dash real cinematic weight!)
    const sub = this.ctx.createOscillator();
    const subG = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(isCrit || isXDash ? 175 : 135, t);
    sub.frequency.exponentialRampToValueAtTime(38, t + (isCrit ? 0.24 : 0.14));
    subG.gain.setValueAtTime(strength * (isCrit ? 0.58 : 0.34), t);
    subG.gain.exponentialRampToValueAtTime(0.0001, t + (isCrit ? 0.26 : 0.15));
    sub.connect(subG);
    subG.connect(panner);
    sub.start(t);
    sub.stop(t + 0.28);
  }

  public playWallHit(speed: number, panX: number, isXDash: boolean): void {
    if (!this.ctx || !this.sfxGain) return;
    if (isXDash) {
      this.playXDash(panX);
      return;
    }
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    const panner = this.ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-0.85, Math.min(0.85, panX / 20)), t);
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(240 + speed * 4, t);
    osc.frequency.exponentialRampToValueAtTime(85, t + 0.09);
    g.gain.setValueAtTime(Math.min(0.26, speed * 0.008), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
    osc.connect(g);
    g.connect(panner);
    panner.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + 0.11);
  }

  public playXDash(panX: number): void {
    if (!this.ctx || !this.sfxGain) return;
    const t = this.ctx.currentTime;
    const panner = this.ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-0.85, Math.min(0.85, panX / 20)), t);
    panner.connect(this.sfxGain);

    // Gear-rail super-acceleration whine!
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(420, t);
    osc.frequency.exponentialRampToValueAtTime(1950, t + 0.42);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(1200, t);
    f.Q.value = 3.5;

    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.28, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);

    osc.connect(f);
    f.connect(g);
    g.connect(panner);
    osc.start(t);
    osc.stop(t + 0.52);
  }

  public playDash(panX: number): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(800, t);
    bp.frequency.exponentialRampToValueAtTime(2800, t + 0.16);
    bp.Q.value = 2.0;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.22, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);

    const panner = this.ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-0.8, Math.min(0.8, panX / 20)), t);

    src.connect(bp);
    bp.connect(g);
    g.connect(panner);
    panner.connect(this.sfxGain);
    src.start(t);
    src.stop(t + 0.2);
  }

  public playLaunchRipcord(isPerfect: boolean): void {
    this.unlock();
    if (!this.ctx || !this.sfxGain) return;
    const t = this.ctx.currentTime;
    // Authentic ratcheting ripcord zip (14 rapid clicks rising in pitch!)
    const clicks = 14;
    for (let i = 0; i < clicks; i++) {
      const ct = t + i * 0.022;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(340 + i * 95, ct);
      g.gain.setValueAtTime(0.12, ct);
      g.gain.exponentialRampToValueAtTime(0.001, ct + 0.018);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(ct);
      osc.stop(ct + 0.02);
    }
    if (isPerfect) {
      // Shimmering Perfect Launch chime!
      [880, 1174.66, 1760].forEach((freq, idx) => {
        const osc = this.ctx!.createOscillator();
        const g = this.ctx!.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t + 0.26 + idx * 0.04);
        g.gain.setValueAtTime(0.18, t + 0.26 + idx * 0.04);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
        osc.connect(g);
        g.connect(this.sfxGain!);
        osc.start(t + 0.26 + idx * 0.04);
        osc.stop(t + 0.68);
      });
    }
  }

  public playCountdownTick(isGo: boolean): void {
    this.unlock();
    if (!this.ctx || !this.sfxGain) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = isGo ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(isGo ? 880 : 520, t);
    if (isGo) osc.frequency.exponentialRampToValueAtTime(1320, t + 0.18);
    g.gain.setValueAtTime(isGo ? 0.26 : 0.18, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + (isGo ? 0.36 : 0.18));
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + 0.38);
  }

  public playUltimate(): void {
    if (!this.ctx || !this.sfxGain) return;
    const t = this.ctx.currentTime;
    const chord = [261.63, 392.0, 523.25, 783.99];
    chord.forEach((f, idx) => {
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = idx % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(f * 0.85, t);
      osc.frequency.exponentialRampToValueAtTime(f * 1.5, t + 0.36);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.13, t + 0.05);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.48);
      osc.connect(g);
      g.connect(this.sfxGain!);
      osc.start(t);
      osc.stop(t + 0.5);
    });
  }

  public playFinish(type: FinishType): void {
    if (!this.ctx || !this.sfxGain) return;
    const t = this.ctx.currentTime;

    if (type === 'BURST') {
      // Massive metallic shatter + sub explosion + tumbling clinks!
      if (this.noiseBuffer) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(1100, t);
        const ng = this.ctx.createGain();
        ng.gain.setValueAtTime(0.45, t);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
        src.connect(hp);
        hp.connect(ng);
        ng.connect(this.sfxGain);
        src.start(t);
        src.stop(t + 0.58);
      }
      const sub = this.ctx.createOscillator();
      const sg = this.ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(160, t);
      sub.frequency.exponentialRampToValueAtTime(28, t + 0.52);
      sg.gain.setValueAtTime(0.65, t);
      sg.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
      sub.connect(sg);
      sg.connect(this.sfxGain);
      sub.start(t);
      sub.stop(t + 0.58);

      // 4 flying part metallic clink echoes
      [0.05, 0.14, 0.25, 0.38].forEach((delay, idx) => {
        const osc = this.ctx!.createOscillator();
        const g = this.ctx!.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1500 + idx * 380, t + delay);
        g.gain.setValueAtTime(0.14, t + delay);
        g.gain.exponentialRampToValueAtTime(0.001, t + delay + 0.18);
        osc.connect(g);
        g.connect(this.sfxGain!);
        osc.start(t + delay);
        osc.stop(t + delay + 0.2);
      });
    } else if (type === 'OVER' || type === 'XTREME') {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(720, t);
      osc.frequency.exponentialRampToValueAtTime(110, t + 0.55);
      g.gain.setValueAtTime(0.28, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.58);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(t);
      osc.stop(t + 0.6);
    } else {
      // Spin finish winding-down tone
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(340, t);
      osc.frequency.exponentialRampToValueAtTime(75, t + 0.45);
      g.gain.setValueAtTime(0.22, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.48);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(t);
      osc.stop(t + 0.5);
    }
  }

  public playVictoryFanfare(): void {
    if (!this.ctx || !this.sfxGain) return;
    const t = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      const nt = t + idx * 0.11;
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(n, nt);
      g.gain.setValueAtTime(0.001, nt);
      g.gain.linearRampToValueAtTime(0.22, nt + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, nt + (idx === 3 ? 0.9 : 0.28));
      osc.connect(g);
      g.connect(this.sfxGain!);
      osc.start(nt);
      osc.stop(nt + 0.95);
    });
  }

  public playUiClick(pitch = 660): void {
    this.unlock();
    if (!this.ctx || !this.sfxGain) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(pitch, t);
    osc.frequency.exponentialRampToValueAtTime(pitch * 1.32, t + 0.055);
    g.gain.setValueAtTime(0.11, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.065);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + 0.07);
  }

  // ==================== DYNAMIC PROCEDURAL SYNTH BATTLE BGM ====================

  public startBgm(): void {
    this.unlock();
    if (!this.ctx || this.bgmRunning) return;
    this.bgmRunning = true;
    this.bgmStep = 0;
    this.bgmNextNoteTime = this.ctx.currentTime + 0.05;
    this.bgmTimer = window.setInterval(() => this.scheduleBgmNotes(), 45);
  }

  public setBgmIntensity(intensity: number): void {
    this.bgmIntensity = Math.max(0, Math.min(1, intensity));
  }

  public stopBgm(): void {
    this.bgmRunning = false;
    if (this.bgmTimer !== null) {
      clearInterval(this.bgmTimer);
      this.bgmTimer = null;
    }
  }

  private scheduleBgmNotes(): void {
    if (!this.ctx || !this.bgmGain || !this.bgmRunning) return;
    const bpm = 128 + this.bgmIntensity * 22; // 128 BPM -> 150 BPM on climax!
    const stepDur = 60 / bpm / 4; // 16th note

    while (this.bgmNextNoteTime < this.ctx.currentTime + 0.14) {
      this.triggerBgmStep(this.bgmStep, this.bgmNextNoteTime, stepDur);
      this.bgmNextNoteTime += stepDur;
      this.bgmStep = (this.bgmStep + 1) % 16;
    }
  }

  private triggerBgmStep(step: number, time: number, dur: number): void {
    if (!this.ctx || !this.bgmGain) return;

    // 1. Punchy 4-on-the-floor kick drum
    if (step % 4 === 0 || (this.bgmIntensity > 0.6 && step === 14)) {
      const kick = this.ctx.createOscillator();
      const kg = this.ctx.createGain();
      kick.type = 'sine';
      kick.frequency.setValueAtTime(132, time);
      kick.frequency.exponentialRampToValueAtTime(38, time + 0.11);
      kg.gain.setValueAtTime(0.32, time);
      kg.gain.exponentialRampToValueAtTime(0.001, time + 0.13);
      kick.connect(kg);
      kg.connect(this.bgmGain);
      kick.start(time);
      kick.stop(time + 0.14);
    }

    // 2. Crisp off-beat hi-hat
    if (this.noiseBuffer && (step % 2 === 1 || this.bgmIntensity > 0.45)) {
      const hat = this.ctx.createBufferSource();
      hat.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(7500, time);
      const hg = this.ctx.createGain();
      const accent = step % 4 === 2 ? 0.085 : 0.04;
      hg.gain.setValueAtTime(accent, time);
      hg.gain.exponentialRampToValueAtTime(0.001, time + 0.035);
      hat.connect(hp);
      hp.connect(hg);
      hg.connect(this.bgmGain);
      hat.start(time);
      hat.stop(time + 0.04);
    }

    // 3. Driving synth bassline (D minor esports groove)
    const bassPattern = [73.42, 73.42, 0, 73.42, 87.31, 0, 98.0, 0, 65.41, 65.41, 0, 65.41, 82.41, 0, 98.0, 110.0];
    const bf = bassPattern[step];
    if (bf > 0) {
      const bass = this.ctx.createOscillator();
      const f = this.ctx.createBiquadFilter();
      const bg = this.ctx.createGain();
      bass.type = 'sawtooth';
      bass.frequency.setValueAtTime(bf, time);
      f.type = 'lowpass';
      f.frequency.setValueAtTime(420 + this.bgmIntensity * 680, time);
      bg.gain.setValueAtTime(0.14, time);
      bg.gain.exponentialRampToValueAtTime(0.001, time + dur * 1.4);
      bass.connect(f);
      f.connect(bg);
      bg.connect(this.bgmGain);
      bass.start(time);
      bass.stop(time + dur * 1.5);
    }

    // 4. High-energy esports synth arpeggio (ramps in as battle heats up!)
    const arpPattern = [293.66, 349.23, 440.0, 523.25, 587.33, 523.25, 440.0, 349.23, 261.63, 329.63, 392.0, 523.25, 440.0, 392.0, 349.23, 329.63];
    if (step % 2 === 0 || this.bgmIntensity > 0.35) {
      const af = arpPattern[step] * (this.bgmIntensity > 0.72 && step % 4 === 0 ? 2 : 1);
      const lead = this.ctx.createOscillator();
      const lg = this.ctx.createGain();
      lead.type = 'triangle';
      lead.frequency.setValueAtTime(af, time);
      lg.gain.setValueAtTime(0.048 + this.bgmIntensity * 0.042, time);
      lg.gain.exponentialRampToValueAtTime(0.001, time + dur * 1.2);
      lead.connect(lg);
      lg.connect(this.bgmGain);
      lead.start(time);
      lead.stop(time + dur * 1.3);
    }
  }
}

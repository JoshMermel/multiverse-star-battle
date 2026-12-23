// Pure Web Audio procedural sound effects (zero external audio files).
// Tuned for a calm pen-and-paper logic puzzle: soft papery clicks for dots
// and erases, a subtle celesta shimmer for stars and wins, and a muted low
// woodblock knock for conflicts. Lazily initializes AudioContext on first
// user gesture and no-ops safely when muted or in non-browser environments.

const DRAG_MIN_INTERVAL_MS = 45;

export class SoundEngine {
  constructor() {
    this._ctx = null;
    this._noiseBuf = null;
    this._enabled = true;
    this._lastDragMs = 0;
  }

  setEnabled(enabled) {
    this._enabled = Boolean(enabled);
  }

  isEnabled() {
    return this._enabled;
  }

  _ensureContext() {
    if (!this._enabled) return null;
    if (typeof window === 'undefined') return null;
    if (!this._ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this._ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this._ctx.state === 'suspended' && typeof this._ctx.resume === 'function') {
      this._ctx.resume().catch(() => {});
    }
    return this._ctx;
  }

  _getNoiseBuffer(ctx) {
    if (this._noiseBuf && this._noiseBuf.sampleRate === ctx.sampleRate) {
      return this._noiseBuf;
    }
    const len = Math.max(1, Math.floor(ctx.sampleRate * 0.15));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this._noiseBuf = buf;
    return buf;
  }

  _paperClick(ctx, { offset = 0, duration = 0.024, centerHz = 2300, q = 1.8, noiseGain = 0.085, bodyStartHz = 260, bodyEndHz = 140, bodyGain = 0.032 } = {}) {
    const now = ctx.currentTime + offset;

    // Band-pass filtered noise burst gives the crisp paper/pencil texture.
    const src = ctx.createBufferSource();
    src.buffer = this._getNoiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(centerHz, now);
    filter.Q.setValueAtTime(q, now);

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.0001, now);
    nGain.gain.exponentialRampToValueAtTime(noiseGain, now + 0.0025);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(ctx.destination);
    src.start(now);
    src.stop(now + duration + 0.01);

    // Subtle short low-mid body transient grounds the click so it doesn't feel thin.
    if (bodyGain > 0) {
      const osc = ctx.createOscillator();
      const bGain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(bodyStartHz, now);
      osc.frequency.exponentialRampToValueAtTime(bodyEndHz, now + duration);

      bGain.gain.setValueAtTime(0.0001, now);
      bGain.gain.exponentialRampToValueAtTime(bodyGain, now + 0.002);
      bGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(bGain);
      bGain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.01);
    }
  }

  _chimeNote(ctx, freq, { offset = 0, duration = 0.24, gain = 0.08, shimmer = 0.2 } = {}) {
    const now = ctx.currentTime + offset;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(gain, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);

    // Soft octave overtone gives a gentle celesta / bell character.
    if (shimmer > 0) {
      const over = ctx.createOscillator();
      const og = ctx.createGain();
      over.type = 'triangle';
      over.frequency.setValueAtTime(freq * 2, now);
      og.gain.setValueAtTime(0.0001, now);
      og.gain.exponentialRampToValueAtTime(gain * shimmer, now + 0.005);
      og.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.55);
      over.connect(og);
      og.connect(ctx.destination);
      over.start(now);
      over.stop(now + duration * 0.55 + 0.02);
    }
  }

  /** Soft papery tap for placing a dot or painting a mark. */
  dot() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    this._paperClick(ctx, {
      duration: 0.022,
      centerHz: 2450,
      q: 1.9,
      noiseGain: 0.08,
      bodyStartHz: 270,
      bodyEndHz: 145,
      bodyGain: 0.028,
    });
  }

  /** Rate-limited, subtly pitch-climbing paper brush tick during drag strokes. */
  dragTick(step = 0, nowMs = Date.now()) {
    if (!this._enabled) return;
    if (nowMs - this._lastDragMs < DRAG_MIN_INTERVAL_MS) return;
    this._lastDragMs = nowMs;
    const ctx = this._ensureContext();
    if (!ctx) return;
    const clamped = Math.min(Math.max(step, 0), 12);
    this._paperClick(ctx, {
      duration: 0.016,
      centerHz: 2050 + clamped * 95,
      q: 2.1,
      noiseGain: 0.055,
      bodyStartHz: 230 + clamped * 10,
      bodyEndHz: 140,
      bodyGain: 0.016,
    });
  }

  /** Softer, slightly lower papery lift for clearing a cell or erasing a mark. */
  clear() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    this._paperClick(ctx, {
      duration: 0.026,
      centerHz: 1450,
      q: 1.4,
      noiseGain: 0.055,
      bodyStartHz: 195,
      bodyEndHz: 115,
      bodyGain: 0.022,
    });
  }

  /** Firmer papery stamp tap with a brief, understated warm resonance. */
  star() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    this._paperClick(ctx, {
      duration: 0.024,
      centerHz: 2750,
      q: 2.0,
      noiseGain: 0.072,
      bodyStartHz: 330,
      bodyEndHz: 185,
      bodyGain: 0.032,
    });
    this._chimeNote(ctx, 523.25, { duration: 0.08, gain: 0.017, shimmer: 0 });
  }

  /** Soft muted low knock for a rule clash or mistake check. */
  conflict() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const knock = (offset, startHz, endHz, gain) => {
      const now = ctx.currentTime + offset;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(startHz, now);
      osc.frequency.exponentialRampToValueAtTime(endHz, now + 0.085);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(gain, now + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.11);
    };
    this._paperClick(ctx, { duration: 0.022, centerHz: 700, q: 1.3, noiseGain: 0.05, bodyGain: 0 });
    knock(0, 175, 130, 0.075);
    knock(0.075, 140, 105, 0.055);
  }

  /** Gentle two-note affirmation for "Correct so far?" when no mistakes are found. */
  ok() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    this._chimeNote(ctx, 523.25, { offset: 0, duration: 0.16, gain: 0.055, shimmer: 0.15 });
    this._chimeNote(ctx, 659.25, { offset: 0.065, duration: 0.22, gain: 0.06, shimmer: 0.18 });
  }

  /** Warm ascending starry chord when a puzzle is solved. */
  win() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const notes = [523.25, 659.25, 783.99, 1046.5]; // C5, E5, G5, C6
    notes.forEach((hz, i) => {
      this._chimeNote(ctx, hz, {
        offset: i * 0.072,
        duration: 0.42 + i * 0.06,
        gain: 0.078 - i * 0.006,
        shimmer: 0.22,
      });
    });
  }

  /** Subtle extra sparkle when solving all of today's Daily puzzles. */
  dailyComplete() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    this._chimeNote(ctx, 1318.51, { offset: 0.34, duration: 0.36, gain: 0.048, shimmer: 0.12 });
    this._chimeNote(ctx, 1567.98, { offset: 0.42, duration: 0.48, gain: 0.052, shimmer: 0.14 });
  }
}

export const sound = new SoundEngine();

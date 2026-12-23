// Tests for the Web Audio procedural sound engine (sound.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SoundEngine } from '../sound.js';

function makeFakeAudioCtx() {
  const counts = { osc: 0, noise: 0, resumed: 0 };
  const param = () => ({
    setValueAtTime() {},
    exponentialRampToValueAtTime() {},
  });
  class FakeAudioContext {
    constructor() {
      this.currentTime = 1;
      this.sampleRate = 44100;
      this.state = 'suspended';
      this.destination = {};
    }
    resume() {
      counts.resumed++;
      this.state = 'running';
      return Promise.resolve();
    }
    createBuffer(_ch, len) {
      return { sampleRate: this.sampleRate, getChannelData: () => new Float32Array(len) };
    }
    createBufferSource() {
      counts.noise++;
      return { buffer: null, connect() {}, start() {}, stop() {} };
    }
    createBiquadFilter() {
      return { type: '', frequency: param(), Q: param(), connect() {} };
    }
    createOscillator() {
      counts.osc++;
      return { type: '', frequency: param(), connect() {}, start() {}, stop() {} };
    }
    createGain() {
      return { gain: param(), connect() {} };
    }
  }
  return { FakeAudioContext, counts };
}

test('SoundEngine defaults enabled and no-ops cleanly without a browser window', () => {
  const engine = new SoundEngine();
  assert.equal(engine.isEnabled(), true);
  assert.doesNotThrow(() => {
    engine.dot();
    engine.dragTick(1, 1000);
    engine.clear();
    engine.star();
    engine.conflict();
    engine.ok();
    engine.win();
    engine.dailyComplete();
  });
});

test('SoundEngine synthesizes all cues when enabled and stays silent when disabled', () => {
  const prevWindow = globalThis.window;
  const { FakeAudioContext, counts } = makeFakeAudioCtx();
  globalThis.window = { AudioContext: FakeAudioContext };
  try {
    const engine = new SoundEngine();
    engine.setEnabled(false);
    engine.dot();
    engine.star();
    engine.win();
    assert.equal(counts.osc, 0);
    assert.equal(counts.noise, 0);

    engine.setEnabled(true);
    engine.dot();
    engine.clear();
    engine.star();
    engine.conflict();
    engine.ok();
    engine.win();
    engine.dailyComplete();

    assert.ok(counts.resumed >= 1, 'resumes a suspended AudioContext on user action');
    assert.ok(counts.noise >= 4, 'plays filtered paper-noise clicks');
    assert.ok(counts.osc >= 15, 'schedules oscillators for taps, knocks, and win arpeggio');
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test('SoundEngine rate-limits dragTick during fast strokes', () => {
  const prevWindow = globalThis.window;
  const { FakeAudioContext, counts } = makeFakeAudioCtx();
  globalThis.window = { AudioContext: FakeAudioContext };
  try {
    const engine = new SoundEngine();
    engine.dragTick(0, 1000);
    engine.dragTick(1, 1010);
    engine.dragTick(2, 1025);
    assert.equal(counts.noise, 1, 'rapid drag ticks within 45ms are throttled');
    engine.dragTick(3, 1050);
    assert.equal(counts.noise, 2, 'drag tick fires again once 45ms has elapsed');
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

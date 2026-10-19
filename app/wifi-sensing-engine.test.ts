import assert from 'node:assert/strict';
import test from 'node:test';
import { WifiSensingEngine } from './wifi-sensing-engine.ts';
import type { CsiPacket } from './wifi-sensing-protocol.ts';

/** Deterministic noise so a failing threshold is reproducible. */
function noise(seed: number) {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x) - 0.5;
}

/** `jitter` is the relative per-bin noise; HE CSI on the real board measured roughly 0.1–0.3. */
function packet(seq: number, shift = 0, jitter = 0.02, channel = 10): CsiPacket {
  return { type: 'csi_features', protocolVersion: 1, seq, timeMs: seq * 200,
    csiPackets: seq * 4, windowPackets: 4, dropped: 0, rssi: -55, channel,
    csiLen: 512, amplitude: Array.from({ length: 8 }, (_, i) =>
      Math.max(1, Math.round((800 + i * 120 + shift * (1 + i * 0.1)) * (1 + jitter * noise(seq * 8 + i))))) };
}

function calibrated(jitter = 0.02) {
  const engine = new WifiSensingEngine();
  engine.startCalibration(1000);
  for (let i = 0; i <= 100; i++) engine.ingest(packet(i + 1, 0, jitter), 1000 + i * 200);
  assert.ok(engine.getBaseline());
  return engine;
}

test('an operator-empty reference survives a quiet occupied refinement and a server reload', () => {
  let engine = new WifiSensingEngine();
  engine.startCalibration(1000, true);
  for (let i = 0; i <= 100; i++) engine.ingest(roomPacket(i + 1, 0.06, 0.08), 1000 + i * 200);
  const empty = engine.getBaseline()!;
  assert.equal(empty.emptyReferenceAt, 21000);
  const initialThreshold = engine.thresholds()!.motion;
  // A shifted but quiet channel, representing a stationary body, must not become "empty".
  for (let i = 0; i < 1100; i++) {
    const next = { ...roomPacket(200 + i, 0.01, 0.015), amplitude: packet(200 + i, 500).amplitude };
    engine.ingest(next, 22000 + i * 200);
    if (i === 500) engine = WifiSensingEngine.fromState(engine.exportState(), 22000 + i * 200);
  }
  assert.ok(engine.autoRefinements() > 0);
  assert.ok(engine.thresholds()!.motion < initialThreshold, 'motion thresholds can still refine');
  assert.deepEqual(engine.getBaseline()!.bins, empty.bins.map(v => Math.round(v * 1e5) / 1e5));
  assert.equal(engine.getBaseline()!.emptyReferenceAt, empty.emptyReferenceAt);
  assert.equal(engine.getReading(242000)?.presence, true, 'not erased by learning the seated person as empty');
  assert.equal(new WifiSensingEngine().restoreBaseline(engine.getBaseline(), 21000 + 86_400_001), false,
    'refinements cannot extend an operator empty reference forever');
});

test('calibration needs 20 seconds and at least 30 reports', () => {
  const engine = new WifiSensingEngine();
  assert.equal(engine.ingest(packet(1), 1000).state, 'UNCALIBRATED');
  engine.startCalibration(1000);
  assert.equal(engine.ingest(packet(2), 1000).state, 'CALIBRATING');
  assert.equal(engine.ingest(packet(3), 21000).state, 'CALIBRATING', 'time alone is not enough');
  assert.equal(engine.getBaseline(), null);
  const ready = calibrated();
  assert.equal(ready.ingest(packet(102), 21400).state, 'NO PRESENCE');
});

test('thresholds scale with the noise measured in the empty room', () => {
  const quiet = calibrated(0.02).thresholds();
  const noisy = calibrated(0.3).thresholds();
  assert.ok(quiet && noisy);
  assert.ok(noisy.presence > quiet.presence * 3);
  assert.ok(noisy.motion > quiet.motion * 3);
});

test('a noisy but unchanged room stays NO PRESENCE', () => {
  const engine = calibrated(0.3);
  let positives = 0;
  for (let i = 0; i < 300; i++) {
    if (engine.ingest(packet(200 + i, 0, 0.3), 30000 + i * 200).presence) positives++;
  }
  assert.ok(positives <= 15, `false presence in ${positives}/300 reports`);
});

test('a persistent amplitude shift becomes presence and leaves after the room settles', () => {
  const engine = calibrated();
  for (let i = 0; i < 15; i++) engine.ingest(packet(110 + i, 250), 22000 + i * 200);
  assert.equal(engine.getReading(25000)?.presence, true);
  assert.equal(engine.getReading(25000)?.state, 'PRESENCE');
  for (let i = 0; i < 40; i++) engine.ingest(packet(130 + i), 26000 + i * 200);
  assert.equal(engine.getReading(34000)?.state, 'NO PRESENCE');
});

test('fast alternating amplitudes are motion; silence loses the signal', () => {
  const engine = calibrated();
  let peak = 0;
  for (let i = 0; i < 20; i++) {
    const reading = engine.ingest(packet(120 + i, i % 2 ? 600 : 0), 24000 + i * 200);
    peak = Math.max(peak, reading.motion);
  }
  assert.ok(peak >= 0.75, `motion peak ${peak}`);
  assert.match(engine.getReading(28000)?.state ?? '', /MOTION/);
  const lost = engine.getReading(40000);
  assert.equal(lost?.state, 'SIGNAL LOST');
  assert.equal(lost?.presence, false);
});

test('baseline is dropped on channel or CSI length change; stale and v1 baselines are refused', () => {
  const engine = calibrated();
  const baseline = engine.getBaseline();
  assert.ok(baseline);
  const other = new WifiSensingEngine();
  assert.equal(other.restoreBaseline({ ...baseline, createdAt: 1 }, 100_000_000), false);
  const v1Shape = { channel: baseline.channel, csiLen: baseline.csiLen, bins: baseline.bins,
    noise: 0.1, createdAt: baseline.createdAt };
  assert.equal(other.restoreBaseline(v1Shape as never, baseline.createdAt + 1000), false);
  assert.equal(other.restoreBaseline(baseline, baseline.createdAt + 1000), true);
  assert.equal(other.ingest(packet(1, 0, 0.02, 6), 23000).state, 'UNCALIBRATED');
  assert.equal(other.getBaseline(), null);
});

function jitterPacket(seq: number, jitter: number, shift = 0): CsiPacket {
  return { ...packet(seq, shift), jitter };
}

function calibratedOnJitter() {
  const engine = new WifiSensingEngine();
  engine.startCalibration(1000);
  // Empty room measured on the board: jitter about 0.008-0.018.
  for (let i = 0; i <= 100; i++) engine.ingest(jitterPacket(i + 1, 0.012 + 0.005 * noise(i)), 1000 + i * 200);
  assert.equal(engine.getBaseline()?.motionSource, 'jitter');
  return engine;
}

test('firmware jitter drives motion when present and calibrates its own threshold', () => {
  const engine = calibratedOnJitter();
  const limits = engine.thresholds();
  assert.ok(limits && limits.motion < 0.03, `jitter threshold ${limits?.motion}`);
  for (let i = 0; i < 20; i++) engine.ingest(jitterPacket(200 + i, 0.012), 30000 + i * 200);
  assert.equal(engine.getReading(34000)?.state, 'NO PRESENCE');
  for (let i = 0; i < 20; i++) engine.ingest(jitterPacket(220 + i, 0.08), 34200 + i * 200);
  assert.match(engine.getReading(38200)?.state ?? '', /MOTION/);
});

test('a report missing jitter keeps the baseline; ~5 s of other firmware drops it', () => {
  const engine = calibratedOnJitter();
  // One report without jitter happens after a gap in AP frames.
  assert.notEqual(engine.ingest(packet(300), 40000).state, 'UNCALIBRATED');
  assert.ok(engine.getBaseline());
  engine.ingest(jitterPacket(301, 0.012), 40200);
  for (let i = 0; i < 24; i++) engine.ingest(packet(302 + i), 40400 + i * 200);
  assert.ok(engine.getBaseline(), 'still kept after 24 reports');
  assert.equal(engine.ingest(packet(330), 46000).state, 'UNCALIBRATED');
  assert.equal(engine.getBaseline(), null);
});

function roomPacket(seq: number, jitter: number, slow: number): CsiPacket {
  return { ...packet(seq), jitter, jitterSlow: slow };
}

test('slow jitter alone reports walking-scale motion', () => {
  const engine = new WifiSensingEngine();
  engine.startCalibration(1000);
  for (let i = 0; i <= 100; i++) engine.ingest(roomPacket(i + 1, 0.03 + 0.01 * noise(i), 0.04 + 0.01 * noise(i + 50)), 1000 + i * 200);
  assert.ok(engine.thresholds()?.slowMotion);
  // A body walking past: the 300 ms decorrelation rises, the 150 ms one barely moves.
  for (let i = 0; i < 20; i++) engine.ingest(roomPacket(200 + i, 0.035, 0.4), 30000 + i * 200);
  assert.match(engine.getReading(34000)?.state ?? '', /MOTION/);
  // Still afterwards: occupancy holds presence for two minutes, then clears.
  for (let i = 0; i < 80; i++) engine.ingest(roomPacket(220 + i, 0.03, 0.04), 34200 + i * 200);
  assert.equal(engine.getReading(50000)?.state, 'PRESENCE');
  for (let i = 0; i < 700; i++) engine.ingest(roomPacket(300 + i, 0.03, 0.04), 50200 + i * 200);
  assert.equal(engine.getReading(190000)?.state, 'NO PRESENCE');
});

test('a seated person who moves now and then stays present; presence clears 2 min after the last motion', () => {
  const engine = new WifiSensingEngine();
  engine.startCalibration(1000);
  for (let i = 0; i <= 100; i++) engine.ingest(roomPacket(i + 1, 0.03 + 0.01 * noise(i), 0.04 + 0.01 * noise(i + 50)), 1000 + i * 200);
  let t = 30000;
  let seq = 200;
  const run = (seconds: number, jitter: number, slow: number) => {
    for (let i = 0; i < seconds * 5; i++) engine.ingest(roomPacket(seq++, jitter, slow), (t += 200));
  };
  // Ten minutes at a desk: still for 90 s, then a few seconds of fidgeting, repeated.
  let alwaysPresent = true;
  for (let round = 0; round < 6; round++) {
    run(4, 0.3, 0.4);
    for (let i = 0; i < 90 * 5; i++) {
      engine.ingest(roomPacket(seq++, 0.03, 0.04), (t += 200));
      if (round > 0 && !engine.getReading(t)?.presence) alwaysPresent = false;
    }
  }
  assert.ok(alwaysPresent, 'presence dropped while the person was only still for 90 s');
  const lastMotion = engine.getReading(t)?.lastMotionAt ?? 0;
  // The 3 s rolling median keeps motion up ~1.5 s after the fidget ends.
  assert.ok(t - lastMotion >= 85_000 && t - lastMotion < 95_000, `last motion ${t - lastMotion} ms ago`);
  run(40, 0.03, 0.04);
  assert.equal(engine.getReading(t)?.state, 'NO PRESENCE');
});

test('a calibration taken while something moved is flagged as busy', () => {
  assert.equal(calibratedOnJitter().calibrationLooksBusy(), false);
  const busy = new WifiSensingEngine();
  busy.startCalibration(1000);
  for (let i = 0; i <= 100; i++) busy.ingest(jitterPacket(i + 1, 0.25 + 0.05 * noise(i)), 1000 + i * 200);
  assert.equal(busy.calibrationLooksBusy(), true);
});

test('a busy calibration refines itself once the area goes quiet, and never gets busier', () => {
  const engine = new WifiSensingEngine();
  engine.startCalibration(1000);
  // Someone moves during calibration.
  for (let i = 0; i <= 100; i++) engine.ingest(roomPacket(i + 1, 0.25 + 0.05 * noise(i), 0.3 + 0.05 * noise(i + 9)), 1000 + i * 200);
  assert.equal(engine.calibrationLooksBusy(), true);
  const busyThreshold = engine.thresholds()?.motion ?? 0;
  // An even busier stretch must not raise the thresholds.
  for (let i = 0; i < 150; i++) engine.ingest(roomPacket(200 + i, 0.5, 0.6), 22000 + i * 200);
  assert.equal(engine.thresholds()?.motion, busyThreshold);
  assert.equal(engine.autoRefinements(), 0);
  // Then the room is still for a minute and a half (refinement needs a minute of history).
  for (let i = 0; i < 450; i++) engine.ingest(roomPacket(400 + i, 0.02 + 0.005 * noise(i), 0.03 + 0.005 * noise(i + 3)), 52000 + i * 200);
  assert.ok(engine.autoRefinements() >= 1);
  assert.equal(engine.calibrationLooksBusy(), false);
  assert.ok((engine.thresholds()?.motion ?? 1) < busyThreshold / 3);
  // Motion of the earlier "busy" size is now reported.
  for (let i = 0; i < 20; i++) engine.ingest(roomPacket(900 + i, 0.25, 0.3), 145000 + i * 200);
  assert.match(engine.getReading(149000)?.state ?? '', /MOTION/);
});

test('one freak lull does not drag the thresholds down', () => {
  const engine = new WifiSensingEngine();
  engine.startCalibration(1000);
  for (let i = 0; i <= 100; i++) engine.ingest(roomPacket(i + 1, 0.04 + 0.01 * noise(i), 0.05 + 0.01 * noise(i + 9)), 1000 + i * 200);
  const before = engine.thresholds()?.motion ?? 0;
  // Five minutes at the calibrated level with a single 20 s lull ten times quieter.
  for (let i = 0; i < 1500; i++) {
    const lull = i >= 700 && i < 800;
    engine.ingest(roomPacket(200 + i, lull ? 0.004 : 0.04 + 0.01 * noise(i), lull ? 0.005 : 0.05 + 0.01 * noise(i + 4)), 22000 + i * 200);
  }
  assert.ok((engine.thresholds()?.motion ?? 0) > before * 0.5, `threshold fell from ${before} to ${engine.thresholds()?.motion}`);
});

test('a room whose noise floor rose for minutes gets higher motion thresholds, capped, shape kept', () => {
  const engine = new WifiSensingEngine();
  engine.startCalibration(1000);
  for (let i = 0; i <= 100; i++) engine.ingest(roomPacket(i + 1, 0.01 + 0.002 * noise(i), 0.01 + 0.002 * noise(i + 9)), 1000 + i * 200);
  const calibrated = engine.thresholds()!;
  const shape = engine.getBaseline()!.bins;
  // Seven minutes of an empty room 2.5x noisier than on calibration day (a public C6 recording did this).
  for (let i = 0; i < 2100; i++) {
    engine.ingest(roomPacket(200 + i, 0.025 + 0.004 * noise(i), 0.026 + 0.004 * noise(i + 5)), 22000 + i * 200);
  }
  const raised = engine.thresholds()!;
  assert.ok(raised.motion > calibrated.motion * 1.5, `motion ${calibrated.motion} -> ${raised.motion}`);
  assert.ok(raised.slowMotion! > calibrated.slowMotion! * 1.5);
  assert.ok(raised.motion <= calibrated.motion * 4 + 1e-9, 'never above 4x the calibration');
  assert.deepEqual(engine.getBaseline()!.bins, shape, 'the empty-room shape is not raised');
  assert.doesNotMatch(engine.getReading(22000 + 2100 * 200)?.state ?? '', /MOTION/);
});

test('thresholds do not rise while quiet stretches keep recurring (a seated person who types)', () => {
  const engine = new WifiSensingEngine();
  engine.startCalibration(1000);
  for (let i = 0; i <= 100; i++) engine.ingest(roomPacket(i + 1, 0.01 + 0.002 * noise(i), 0.01 + 0.002 * noise(i + 9)), 1000 + i * 200);
  const before = engine.thresholds()!.motion;
  // Seven minutes alternating 30 s of typing-level motion with 30 s at the calibrated level.
  for (let i = 0; i < 2100; i++) {
    const typing = Math.floor(i / 150) % 2 === 0;
    const level = typing ? 0.05 : 0.01;
    engine.ingest(roomPacket(200 + i, level + 0.002 * noise(i), level + 0.002 * noise(i + 5)), 22000 + i * 200);
  }
  assert.equal(engine.thresholds()!.motion, before);
});

test('the raise is capped at 4x the calibration however loud the floor gets', () => {
  const engine = new WifiSensingEngine();
  engine.startCalibration(1000);
  for (let i = 0; i <= 100; i++) engine.ingest(roomPacket(i + 1, 0.01 + 0.002 * noise(i), 0.01 + 0.002 * noise(i + 9)), 1000 + i * 200);
  const calibrated = engine.thresholds()!;
  for (let i = 0; i < 4200; i++) engine.ingest(roomPacket(200 + i, 0.2 + 0.01 * noise(i), 0.2 + 0.01 * noise(i + 5)), 22000 + i * 200);
  assert.ok(engine.thresholds()!.motion <= calibrated.motion * 4 + 1e-9);
  assert.ok(engine.thresholds()!.motion > calibrated.motion * 3);
});

test('a raised baseline saved and restored after a reload keeps the original 4x cap', () => {
  const engine = new WifiSensingEngine();
  engine.startCalibration(1000);
  for (let i = 0; i <= 100; i++) engine.ingest(roomPacket(i + 1, 0.01 + 0.002 * noise(i), 0.01 + 0.002 * noise(i + 9)), 1000 + i * 200);
  const calibrated = engine.thresholds()!.motion;
  let t = 22000;
  for (let i = 0; i < 4200; i++, t += 200) engine.ingest(roomPacket(200 + i, 0.2 + 0.01 * noise(i), 0.2 + 0.01 * noise(i + 5)), t);
  // What the dashboard stores in localStorage, then a page reload.
  const saved = JSON.parse(JSON.stringify(engine.getBaseline()));
  const reloaded = new WifiSensingEngine();
  assert.equal(reloaded.restoreBaseline(saved, t), true);
  for (let i = 0; i < 4200; i++, t += 200) reloaded.ingest(roomPacket(5000 + i, 0.5 + 0.01 * noise(i), 0.5 + 0.01 * noise(i + 5)), t);
  assert.ok(reloaded.thresholds()!.motion <= calibrated * 4 + 1e-9, `${reloaded.thresholds()!.motion} > 4x ${calibrated}`);
});

test('a stored baseline with a corrupt calibration reference is refused', () => {
  const engine = calibrated();
  const saved = { ...engine.getBaseline()!, calibratedMotionNoise: -1 };
  assert.equal(new WifiSensingEngine().restoreBaseline(saved, saved.createdAt), false);
});

test('a raise, then a quieter stretch, then a louder floor still stays within 4x the calibration', () => {
  const engine = new WifiSensingEngine();
  engine.startCalibration(1000);
  for (let i = 0; i <= 100; i++) engine.ingest(roomPacket(i + 1, 0.01 + 0.002 * noise(i), 0.01 + 0.002 * noise(i + 9)), 1000 + i * 200);
  const calibrated = engine.thresholds()!.motion;
  let t = 22000;
  let seq = 200;
  const phase = (level: number, reports: number) => {
    for (let i = 0; i < reports; i++, t += 200, seq++) {
      engine.ingest(roomPacket(seq, level + 0.05 * level * noise(seq), level + 0.05 * level * noise(seq + 5)), t);
    }
  };
  phase(0.2, 4200);
  const raised = engine.thresholds()!.motion;
  assert.ok(raised > calibrated * 3, `first raise ${raised} vs ${calibrated}`);
  // Quieter than the raised floor but louder than the calibration: thresholds come down.
  phase(0.03, 4200);
  const lowered = engine.thresholds()!.motion;
  assert.ok(lowered < raised, `lowered ${lowered} vs raised ${raised}`);
  phase(0.6, 6000);
  assert.ok(engine.thresholds()!.motion <= calibrated * 4 + 1e-9,
    `${engine.thresholds()!.motion} > 4x ${calibrated}`);
});

test('exported state carries the engine across instances without changing its readings', () => {
  const continuous = calibrated();
  const restored = calibrated();
  const states: string[] = [];
  for (let i = 0; i < 60; i++) {
    const p = packet(200 + i, i % 2 ? 600 : 0);
    const a = continuous.ingest(p, 30000 + i * 200);
    // The server round-trips the state through JSON on every post.
    const copy = WifiSensingEngine.fromState(JSON.parse(JSON.stringify(restored.exportState())), 30000 + i * 200);
    const b = copy.ingest(p, 30000 + i * 200);
    Object.assign(restored, copy);
    assert.equal(b.state, a.state, `report ${i}`);
    assert.ok(Math.abs(b.motion - a.motion) < 1e-3);
    states.push(b.state);
  }
  assert.ok(states.includes('HIGH MOTION') || states.includes('MOTION'));
});

test('malformed or foreign state starts a fresh engine instead of throwing', () => {
  for (const bad of [null, 'x', { v: 2 }, { v: 1, baseline: { bins: [1] } }, { ...calibrated().exportState(), recentMotion: ['a'] }]) {
    const engine = WifiSensingEngine.fromState(bad, 30000);
    assert.equal(engine.getBaseline(), null);
    assert.equal(engine.ingest(packet(1), 30000).state, 'UNCALIBRATED');
  }
});

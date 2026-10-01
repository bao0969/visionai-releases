// Replays a recorded ESP32-C6 serial capture through the browser parser and
// sensing engine, using the board's own timeMs as the clock.
//
//   node --experimental-strip-types scripts/replay-wifi-csi.ts capture.log [--calibrate-from=<seconds>]
//
// The first CALIBRATION_MS of CSI frames are used as the empty-room calibration, so
// the result is only meaningful when that stretch really was empty.
import { readFileSync } from 'node:fs';
import { CALIBRATION_MS, WifiSensingEngine, type SensingState } from '../app/wifi-sensing-engine.ts';
import { parseWifiProtocolLine, type CsiPacket } from '../app/wifi-sensing-protocol.ts';

const path = process.argv.slice(2).find(arg => !arg.startsWith('--'));
if (!path) {
  console.error('usage: replay-wifi-csi.ts <capture.log> [--calibrate-from=<seconds>]');
  process.exit(2);
}

const frames: CsiPacket[] = [];
let errors = 0;
for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
  const result = parseWifiProtocolLine(line.replace(/^\uFEFF/, ''));
  if (result.kind === 'error') errors++;
  if (result.kind === 'packet' && result.packet.type === 'csi_features') frames.push(result.packet);
}
if (frames.length === 0) {
  console.error('no csi_features frames in capture');
  process.exit(1);
}

// --calibrate-from=<seconds>: calibrate on a later stretch known to be empty,
// then replay the whole capture against that baseline.
const calibrateFrom = Number(process.argv.find(arg => arg.startsWith('--calibrate-from='))?.split('=')[1] ?? 0);
const start = frames[0].timeMs;
const engine = new WifiSensingEngine();
if (calibrateFrom > 0) {
  const from = start + calibrateFrom * 1000;
  engine.startCalibration(from);
  for (const frame of frames) {
    if (frame.timeMs >= from && !engine.getBaseline()) engine.ingest(frame, frame.timeMs);
  }
  if (!engine.getBaseline()) {
    console.error('calibration window did not complete');
    process.exit(1);
  }
  engine.resetSignal();
} else {
  engine.startCalibration(start);
}
const perMinute = new Map<number, { total: number; present: number }>();
const counts = new Map<SensingState, number>();
const timeline: string[] = [];
let lastState: SensingState | null = null;
for (const frame of frames) {
  const reading = engine.ingest(frame, frame.timeMs);
  counts.set(reading.state, (counts.get(reading.state) ?? 0) + 1);
  const minute = Math.floor((frame.timeMs - start) / 60_000);
  const bucket = perMinute.get(minute) ?? { total: 0, present: 0 };
  bucket.total++;
  if (reading.presence) bucket.present++;
  perMinute.set(minute, bucket);
  if (reading.state !== lastState) {
    timeline.push(`${((frame.timeMs - start) / 1000).toFixed(1)}s ${reading.state}`);
    lastState = reading.state;
  }
}
const baseline = engine.getBaseline();
const limits = engine.thresholds();
const round = (value: number) => Number(value.toFixed(4));
console.log(JSON.stringify({
  frames: frames.length,
  parseErrors: errors,
  calibrateSeconds: CALIBRATION_MS / 1000,
  calibrateFrom,
  presenceNoise: baseline ? round(baseline.presenceNoise) : null,
  motionNoise: baseline ? round(baseline.motionNoise) : null,
  thresholds: limits ? { presence: round(limits.presence), motion: round(limits.motion) } : null,
  states: Object.fromEntries(counts),
  transitions: timeline.length,
  presenceShareByMinute: Object.fromEntries([...perMinute].map(([minute, b]) => [minute, Number((b.present / b.total).toFixed(2))])),
  timeline: timeline.slice(0, 40),
}, null, 2));

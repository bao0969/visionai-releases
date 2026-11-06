// Causal heuristic comparison on the SAME HomeOccupancy window endpoints.
// Input is an offline manifest exported AFTER the learned model is frozen.
// Calibrate only on empty_1; never calibrate on validation/test empty files.
// node --experimental-strip-types scripts/score-wifi-home.ts manifest.json
import { readFileSync } from 'node:fs';
import { WifiSensingEngine } from '../app/wifi-sensing-engine.ts';
import { parseWifiProtocolLine, type CsiPacket } from '../app/wifi-sensing-protocol.ts';

type Input = { name: string; path: string; starts: number[] };
type Manifest = { calibration: string; files: Input[] };
function packets(path: string): CsiPacket[] {
  return readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean).map(line => {
    const result = parseWifiProtocolLine(line);
    if (result.kind !== 'packet' || result.packet.type !== 'csi_features') throw new Error('Invalid CSI report');
    return result.packet;
  });
}
const manifest = JSON.parse(readFileSync(process.argv[2], 'utf8')) as Manifest;
const calibration = packets(manifest.calibration);
const reference = new WifiSensingEngine();
reference.startCalibration(calibration[0].timeMs, true);
for (const packet of calibration) {
  reference.ingest(packet, packet.timeMs);
  if (reference.getBaseline()) break;
}
const baseline = reference.getBaseline();
if (!baseline) throw new Error('Training-empty calibration failed');
const rows = manifest.files.map(file => {
  const reports = packets(file.path);
  const engine = new WifiSensingEngine();
  const now = reports[0].timeMs;
  if (!engine.restoreBaseline({ ...baseline, createdAt: now, emptyReferenceAt: now }, now)) {
    throw new Error('Baseline could not be restored');
  }
  const readings = reports.map(packet => engine.ingest(packet, packet.timeMs));
  const samples = file.starts.map(start => {
    const first = reports.findIndex(p => p.timeMs >= start);
    const reading = readings[first + 49];
    if (!reading || reports[first + 49].timeMs >= start + 10_000) throw new Error('Window mismatch');
    return { start, presence: reading.presence, state: reading.state };
  });
  const afterHold = samples.filter(s => s.start >= 130_000);
  const summarize = (items: typeof samples) => ({
    windows: items.length,
    presentShare: items.length ? items.filter(s => s.presence).length / items.length : null,
    motionShare: items.length ? items.filter(s => s.state === 'MOTION' || s.state === 'HIGH MOTION').length / items.length : null,
  });
  return { file: file.name, overall: summarize(samples), after130s: summarize(afterHold) };
});
console.log(JSON.stringify({ calibration: 'empty_1.csv, first 20 seconds, operator-declared empty',
  comparison: 'causal heuristic and fitted model at identical complete 10-second window endpoints', rows }, null, 2));

// Scores the sensing engine against a labeled recording.
//
//   node --experimental-strip-types scripts/score-wifi-csi.ts reports.log labels.json
//
// reports.log: csi_features JSON lines whose timeMs is wall-clock milliseconds.
// labels.json: [{ "name": "STILL" | "WAVE", "from": ms, "to": ms }, ...]
// For every STILL phase in turn, the engine calibrates on that phase and is
// scored on all the others, so a result does not hinge on one lucky baseline.
// The first 3 s and last 1 s of each phase are transitions and are not scored.
import { readFileSync } from 'node:fs';
import { WifiSensingEngine } from '../app/wifi-sensing-engine.ts';
import { parseWifiProtocolLine, type CsiPacket } from '../app/wifi-sensing-protocol.ts';

type Phase = { name: string; from: number; to: number };
const [reportPath, labelPath] = process.argv.slice(2);
if (!reportPath || !labelPath) {
  console.error('usage: score-wifi-csi.ts <reports.log> <labels.json>');
  process.exit(2);
}
const frames: CsiPacket[] = [];
for (const line of readFileSync(reportPath, 'utf8').split(/\r?\n/)) {
  const result = parseWifiProtocolLine(line);
  if (result.kind === 'packet' && result.packet.type === 'csi_features') frames.push(result.packet);
}
const phases = JSON.parse(readFileSync(labelPath, 'utf8')) as Phase[];
const scored = (phase: Phase, t: number) => t >= phase.from + 3000 && t < phase.to - 1000;

const runs = [];
for (const [calibrationIndex, calibration] of phases.entries()) {
  if (calibration.name !== 'STILL') continue;
  const engine = new WifiSensingEngine();
  engine.startCalibration(calibration.from + 2000);
  for (const frame of frames) {
    if (frame.timeMs >= calibration.from + 2000 && !engine.getBaseline()) engine.ingest(frame, frame.timeMs);
  }
  if (!engine.getBaseline()) continue;
  engine.resetSignal();
  const perPhase = phases.map(() => ({ motion: 0, total: 0 }));
  for (const frame of frames) {
    const reading = engine.ingest(frame, frame.timeMs);
    const index = phases.findIndex(phase => scored(phase, frame.timeMs));
    if (index < 0 || index === calibrationIndex) continue;
    perPhase[index].total++;
    if (reading.state === 'MOTION' || reading.state === 'HIGH MOTION') perPhase[index].motion++;
  }
  let correct = 0;
  let total = 0;
  const detail = phases.map((phase, i) => {
    const { motion, total: n } = perPhase[i];
    if (!n) return `${phase.name[0]}  -  `;
    correct += phase.name === 'WAVE' ? motion : n - motion;
    total += n;
    return `${phase.name[0]}${(motion / n).toFixed(2)}`;
  });
  const wavePhases = phases.map((p, i) => [p, perPhase[i]] as const).filter(([p, s]) => p.name === 'WAVE' && s.total);
  const stillPhases = phases.map((p, i) => [p, perPhase[i]] as const).filter(([p, s]) => p.name === 'STILL' && s.total);
  runs.push({
    calibratedOn: calibrationIndex,
    busyCalibration: engine.calibrationLooksBusy(),
    motionThreshold: Number(engine.thresholds()?.motion.toFixed(4)),
    accuracy: Number((correct / total).toFixed(3)),
    // A phase counts as detected when most of its scored reports agree with its label.
    wavePhasesDetected: `${wavePhases.filter(([, s]) => s.motion / s.total > 0.5).length}/${wavePhases.length}`,
    stillPhasesQuiet: `${stillPhases.filter(([, s]) => s.motion / s.total < 0.5).length}/${stillPhases.length}`,
    motionShareByPhase: detail.join(' '),
  });
}
console.log(JSON.stringify(runs, null, 2));

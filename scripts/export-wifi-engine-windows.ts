// Evaluation-only adapter: reuses the production engine and existing calibration parser.
// Input contains explicit fold-specific calibration ids; no automatic test fallback.
import { readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { WifiSensingEngine } from '../app/wifi-sensing-engine.ts';
import { calibrate, loadReports } from './score-wifi-csi-sessions.ts';

type Item = { id: string; reports: string; calibration: string };
const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('usage: export-wifi-engine-windows.ts manifest.json output.json');
const items = JSON.parse(readFileSync(input, 'utf8')) as Item[];
const baselines = new Map<string, ReturnType<typeof calibrate>>();
const result: Record<string, unknown> = {};
for (const item of items) {
  if (!baselines.has(item.calibration)) baselines.set(item.calibration, calibrate(loadReports(item.calibration)));
  const calibration = baselines.get(item.calibration);
  if (!calibration) { result[item.id] = { error: 'empty calibration did not complete' }; continue; }
  const frames = loadReports(item.reports);
  const engine = new WifiSensingEngine();
  const start = frames[0]?.timeMs ?? 0;
  engine.restoreBaseline({ ...calibration.baseline, createdAt: start }, start);
  const states = [];
  for (const frame of frames) {
    const before = performance.now();
    const reading = engine.ingest(frame, frame.timeMs);
    const elapsedMs = performance.now() - before;
    states.push({ timeMs: frame.timeMs, prediction: reading.state === 'MOTION' || reading.state === 'HIGH MOTION'
      ? 2 : reading.presence ? 1 : 0, elapsedMs, usable: frame.timeMs - start >= 5000 });
  }
  result[item.id] = { states, peakProcessRssBytes: Math.max(process.memoryUsage().rss, process.resourceUsage().maxRSS * 1024) };
}
writeFileSync(output, JSON.stringify(result));

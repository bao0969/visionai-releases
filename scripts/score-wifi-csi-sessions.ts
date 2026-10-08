// Scores the Wi-Fi sensing engine on labelled recordings from many rooms and boards.
//
//   node --experimental-strip-types scripts/score-wifi-csi-sessions.ts <dataset_info.json> <reports-dir> [--json]
//
// dataset_info.json: espectre's catalogue (https://github.com/francescopace/espectre/tree/main/data),
// labels `empty`, `static_presence`, `motion`, with chip, environment, device_id and dataset_role.
// reports-dir: one `<recording>.log` of csi_features lines per recording, made with
// scripts/emulate-csi-reports.py.
//
// Protocol, the one the app asks of an operator: per board and room, the engine
// calibrates on one empty recording (selection/train role first) and is then
// scored on every other recording of that board and room, each from a fresh
// signal with the stored baseline. The first 5 s of a recording are warm-up.
// Recordings marked `exclude` by the publisher are skipped.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { WifiSensingEngine } from '../app/wifi-sensing-engine.ts';
import { parseWifiProtocolLine, type CsiPacket } from '../app/wifi-sensing-protocol.ts';

type Entry = { filename: string; chip: string; environment: string; device_id: string; dataset_role: string };
type Catalogue = { files: Record<string, Entry[]> };
type Recording = Entry & { label: string; frames: CsiPacket[] };

const WARMUP_MS = 5_000;
const ROLE_ORDER = ['selection', 'train', 'holdout'];

export function loadReports(path: string): CsiPacket[] {
  const frames: CsiPacket[] = [];
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const result = parseWifiProtocolLine(line);
    if (result.kind === 'packet' && result.packet.type === 'csi_features') frames.push(result.packet);
  }
  return frames;
}

/** The baseline from the start of an empty recording, and the time calibration ended. */
export function calibrate(frames: CsiPacket[]) {
  const engine = new WifiSensingEngine();
  engine.startCalibration(frames[0]?.timeMs ?? 0);
  for (const frame of frames) {
    engine.ingest(frame, frame.timeMs);
    const baseline = engine.getBaseline();
    if (baseline) return { baseline, endedAt: frame.timeMs };
  }
  return null;
}

type Baseline = NonNullable<ReturnType<typeof calibrate>>['baseline'];

export function scoreRecording(frames: CsiPacket[], baseline: Baseline) {
  const engine = new WifiSensingEngine();
  const start = frames[0]?.timeMs ?? 0;
  engine.restoreBaseline({ ...baseline, createdAt: start }, start);
  let total = 0, motion = 0, presence = 0;
  for (const frame of frames) {
    const reading = engine.ingest(frame, frame.timeMs);
    if (frame.timeMs - start < WARMUP_MS) continue;
    total++;
    if (reading.state === 'MOTION' || reading.state === 'HIGH MOTION') motion++;
    if (reading.presence) presence++;
  }
  return { total, motionShare: total ? motion / total : 0, presenceShare: total ? presence / total : 0 };
}

function main() {
  const [cataloguePath, reportsDir] = process.argv.slice(2).filter(a => !a.startsWith('--'));
  if (!cataloguePath || !reportsDir) {
    console.error('usage: score-wifi-csi-sessions.ts <dataset_info.json> <reports-dir> [--json]');
    process.exit(2);
  }
  const catalogue = JSON.parse(readFileSync(cataloguePath, 'utf8')) as Catalogue;
  const recordings: Recording[] = [];
  for (const [label, entries] of Object.entries(catalogue.files)) {
    for (const entry of entries) {
      if (entry.dataset_role === 'exclude') continue;
      const path = join(reportsDir, entry.filename.replace(/\.npz$/, '.log'));
      if (!existsSync(path)) continue;
      recordings.push({ ...entry, label, frames: loadReports(path) });
    }
  }
  const groups = new Map<string, Recording[]>();
  for (const recording of recordings) {
    const key = `${recording.device_id}|${recording.environment}`;
    groups.set(key, [...(groups.get(key) ?? []), recording]);
  }
  const rows = [];
  for (const [key, members] of groups) {
    const empties = members.filter(r => r.label === 'empty')
      .sort((a, b) => ROLE_ORDER.indexOf(a.dataset_role) - ROLE_ORDER.indexOf(b.dataset_role));
    const calibration = empties[0];
    if (!calibration) continue;
    const calibrated = calibrate(calibration.frames);
    if (!calibrated) continue;
    for (const recording of members) {
      // The calibration recording is scored on what follows its calibration
      // window: the same session, but frames the baseline never saw.
      const frames = recording === calibration
        ? recording.frames.filter(frame => frame.timeMs > calibrated.endedAt) : recording.frames;
      if (frames.length < 50) continue;
      rows.push({ group: key, chip: recording.chip, environment: recording.environment, label: recording.label,
        role: recording.dataset_role, file: recording.filename, calibration: recording === calibration,
        ...scoreRecording(frames, calibrated.baseline) });
    }
  }
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(rows, null, 1));
    return;
  }
  const summary = new Map<string, { n: number; motion: number; presence: number; detected: number }>();
  for (const row of rows) {
    for (const key of [row.label, `${row.label} ${row.chip}`]) {
      const s = summary.get(key) ?? { n: 0, motion: 0, presence: 0, detected: 0 };
      s.n++;
      s.motion += row.motionShare;
      s.presence += row.presenceShare;
      // A recording "reads as occupied" when presence holds for most of it.
      s.detected += row.presenceShare > 0.5 ? 1 : 0;
      summary.set(key, s);
    }
  }
  console.log('label/chip                 recs  mean MOTION share  mean presence share  recordings mostly "present"');
  for (const [key, s] of [...summary].sort()) {
    console.log(`${key.padEnd(26)} ${String(s.n).padStart(4)}  ${(s.motion / s.n).toFixed(3).padStart(17)}  `
      + `${(s.presence / s.n).toFixed(3).padStart(19)}  ${s.detected}/${s.n}`);
  }
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('score-wifi-csi-sessions.ts')) main();

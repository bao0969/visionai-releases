// Runs a VisionAI person tracker over MOT17 public detections and writes MOT
// result files. Usage:
//   node --experimental-strip-types run-mot.mjs <repo> <MOT17/train> <out> <tracker: byte|greedy> <stride> <detector> <minScore>
// stride N keeps every N-th frame (the dashboard runs at 1-10 fps, MOT17 at 14-30).
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [repo, train, out, kind, strideText, detector, minScoreText] = process.argv.slice(2);
const stride = Number(strideText);
const minScore = Number(minScoreText);
const tracker = await import(pathToFileURL(join(repo, 'lib/ai/person-tracker.ts')).href);
const tuning = JSON.parse(process.env.TRACKER_TUNING || '{}');
const ttl = Number(process.env.TRACKER_TTL_MS || 2000);
const update = kind === 'greedy' ? tracker.updateGreedyPersonTracker
  : (state, dets, at) => tracker.updatePersonTracker(state, dets, at, ttl, tuning);
mkdirSync(out, { recursive: true });

for (const seq of readdirSync(train).filter((name) => name.endsWith(`-${detector}`))) {
  const ini = readFileSync(join(train, seq, 'seqinfo.ini'), 'utf8');
  const fps = Number(/frameRate=(\d+)/.exec(ini)[1]);
  const length = Number(/seqLength=(\d+)/.exec(ini)[1]);
  const byFrame = new Map();
  for (const line of readFileSync(join(train, seq, 'det', 'det.txt'), 'utf8').trim().split(/\r?\n/)) {
    const [frame, , x, y, w, h, score] = line.split(',').map(Number);
    if (score < minScore) continue;
    const list = byFrame.get(frame) ?? [];
    list.push({ x1: x, y1: y, x2: x + w, y2: y + h, score });
    byFrame.set(frame, list);
  }
  let state = tracker.createPersonTracker();
  const rows = [];
  for (let frame = 1; frame <= length; frame += stride) {
    const dets = byFrame.get(frame) ?? [];
    state = update(state, dets, (frame - 1) / fps * 1000);
    for (const t of state.tracks) rows.push(`${frame},${t.trackId},${t.x1.toFixed(1)},${t.y1.toFixed(1)},${(t.x2 - t.x1).toFixed(1)},${(t.y2 - t.y1).toFixed(1)},1,-1,-1,-1`);
  }
  writeFileSync(join(out, `${seq}.txt`), rows.join('\n') + '\n');
}

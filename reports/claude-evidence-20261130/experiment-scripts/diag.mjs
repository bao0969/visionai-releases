/** Per-clip diagnosis of the ActionShadow fall runtime on a replay (read-only).
 * node --experimental-strip-types diag.mjs <replay.jsonl> <model.json> <out.jsonl> [split=val]
 * For each clip: per pose run, the max falling probability across tracks and the runtime's check text,
 * plus the first detection time at the model's own threshold. */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const REPO = 'E:/du-an/';
const { ActionShadow } = await import(pathToFileURL(REPO + 'lib/ai/action-shadow.ts'));
const { parseActionModel } = await import(pathToFileURL(REPO + 'lib/ai/action-model.ts'));
const [input, modelPath, out, split = 'val', thr] = process.argv.slice(2);
const raw = JSON.parse(readFileSync(modelPath, 'utf8'));
if (thr) raw.thresholds = { ...raw.thresholds, falling: Number(thr) };
const model = parseActionModel(raw);
const lines = readFileSync(input, 'utf8').trim().split('\n');
const rows = [];
for (const line of lines) {
  const clip = JSON.parse(line);
  if (split !== 'all' && clip.split !== split) continue;
  let now = 0;
  const engine = new ActionShadow(model, () => now, {});
  const series = [];
  let falls = 0;
  for (const frame of clip.frames) {
    now = frame.captureTimeMs;
    engine.observe(now, frame.observations);
    const scores = engine.latest(now).filter((s) => s.captureTimeMs === now);
    const present = frame.observations.filter((o) => o.skeleton).length;
    let p = 0, check = null, det = false;
    for (const s of scores) {
      if (s.probabilities.falling >= p) { p = s.probabilities.falling; check = s.checks.falling ?? null; }
      if (s.detected.includes('falling')) det = true;
    }
    const ev = engine.summary().events.falling;
    series.push([+(now / 1000).toFixed(3), present, +p.toFixed(4), check, det ? 1 : 0, ev > falls ? 1 : 0]);
    falls = ev;
  }
  const { frames, ...info } = clip; void frames;
  rows.push({ ...info, threshold: model.thresholds.falling, series });
}
writeFileSync(out, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log('clips', rows.length);

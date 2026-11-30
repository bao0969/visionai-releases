/** Validation-only sweep of ActionShadow runtime options x thresholds for one or more models.
 * node --experimental-strip-types sweep.mjs <replay.jsonl> <split> <model.json> [model2.json ...]
 * Prints, per model/option/threshold: on-time recall (3 s), false-alarm clips / negatives. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const REPO = 'E:/du-an/';
const { ActionShadow } = await import(pathToFileURL(REPO + 'lib/ai/action-shadow.ts'));
const { parseActionModel } = await import(pathToFileURL(REPO + 'lib/ai/action-model.ts'));
const [input, split, ...models] = process.argv.slice(2);
const clips = readFileSync(input, 'utf8').trim().split('\n').map(JSON.parse).filter((c) => split === 'all' || c.split === split);
const OPTIONS = {
  original: {}, trajectory: { fallMotion: 'trajectory' }, sampled: { fallMotion: 'sampled' },
  hyst: { fallSupport: 'hysteresis' }, traj_hyst: { fallMotion: 'trajectory', fallSupport: 'hysteresis' },
  preview: { fallPreview: true },
};
const only = process.env.OPTS ? process.env.OPTS.split(',') : Object.keys(OPTIONS);
const THR = (process.env.THR || '0.5,0.6,0.7,0.8,0.85,0.9,0.95,0.975,0.99').split(',').map(Number);
function run(model, opts, clip) {
  let now = 0;
  const engine = new ActionShadow(model, () => now, opts);
  const starts = []; let n = 0;
  for (const f of clip.frames) {
    now = f.captureTimeMs; engine.observe(now, f.observations);
    const e = engine.summary().events.falling;
    if (e > n) starts.push(now / 1000); n = e;
  }
  return starts;
}
for (const path of models) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  for (const name of only) {
    const best = [];
    for (const thr of THR) {
      const model = parseActionModel({ ...raw, thresholds: { ...raw.thresholds, falling: thr } });
      let timed = 0, hit = 0, neg = 0, fa = 0, pos = 0, posHit = 0;
      for (const c of clips) {
        const s = run(model, OPTIONS[name], c);
        if (c.truth === 'falling') {
          pos++; if (s.length) posHit++;
          if (Number.isFinite(c.first_fall_s)) { timed++; if (s.some((t) => t >= c.first_fall_s && t <= c.first_fall_s + 3)) hit++; }
        } else { neg++; if (s.length) fa++; }
      }
      best.push({ thr, hit, timed, fa, neg, posHit, pos });
    }
    console.log(path.split(/[\\/]/).slice(-2).join('/'), name.padEnd(10),
      best.map((b) => `${b.thr}:${b.hit}/${b.timed} fa${b.fa}/${b.neg} c${b.posHit}`).join('  '));
  }
}

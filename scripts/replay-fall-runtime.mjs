/** Replay any revision of the fall runtime (lib/ai/action-shadow.ts) on pose replays.
 *
 * VISIONAI_ACTION_LIB=<dir with action-*.ts> VISIONAI_ACTION_OPTIONS='{"fallPreview":true}' \
 *   node --experimental-strip-types scripts/replay-fall-runtime.mjs <model.json> <out.json> <replay.jsonl>... -- <manifest.jsonl>...
 *
 * Every clip (falls and non-falls) runs through a fresh ActionShadow, as the
 * live client does. A clip "alarms" when the shadow records any `falling`
 * event. Falls with an onset in a manifest are timed: within 3 s = first event
 * starts in [onset - 0.5 s, onset + 3 s]; early = before that. Groups: source,
 * camera_view, and for non-falls the manifest's source_label. */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const lib = process.env.VISIONAI_ACTION_LIB ? pathToFileURL(resolve(process.env.VISIONAI_ACTION_LIB)).href + '/' : new URL('../lib/ai/', import.meta.url).href;
const options = process.env.VISIONAI_ACTION_OPTIONS ? JSON.parse(process.env.VISIONAI_ACTION_OPTIONS) : undefined;
const { ActionShadow } = await import(lib + 'action-shadow.ts');
const { parseActionModel } = await import(lib + 'action-model.ts');

const args = process.argv.slice(2);
const split = args.indexOf('--');
const [modelPath, outPath, ...replays] = args.slice(0, split);
const manifests = args.slice(split + 1);
const model = parseActionModel(JSON.parse(readFileSync(modelPath, 'utf8')));
const meta = new Map();
for (const path of manifests) {
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const segment = (row.segments ?? []).find((s) => s.label === 'falling' || s.label === 'fall');
    meta.set(row.sample_id, { onset: row.first_fall_s ?? segment?.start_s ?? null, view: row.camera_view ?? null,
      label: row.source_label ?? null });
  }
}
const groups = {};
const clips = [];
const add = (key, row) => {
  const g = groups[key] ??= { falls: 0, caught: 0, timed: 0, timely: 0, early: 0, negatives: 0, alarms: 0, alarm_ids: [] };
  if (row.fall) {
    g.falls += 1; g.caught += row.event !== null;
    if (row.onset !== null) { g.timed += 1; g.timely += row.outcome === 'timely'; g.early += row.outcome === 'early'; }
  } else { g.negatives += 1; if (row.event !== null) { g.alarms += 1; g.alarm_ids.push(row.id); } }
};
for (const path of replays) {
  for (const line of readFileSync(path, 'utf8').trim().split('\n')) {
    const clip = JSON.parse(line);
    if (clip.split !== 'test' && clip.split !== 'val') continue;
    let now = 0;
    const engine = options ? new ActionShadow(model, () => now, options) : new ActionShadow(model, () => now);
    for (const frame of clip.frames) { now = frame.captureTimeMs; engine.observe(frame.captureTimeMs, frame.observations); }
    const first = engine.summary().recent.find((event) => event.kind === 'falling') ?? null;
    const m = meta.get(clip.sample_id) ?? { onset: null, view: null, label: null };
    const fall = clip.truth === 'falling';
    const onsetMs = m.onset === null ? null : m.onset * 1000;
    const outcome = !first ? 'none' : onsetMs === null ? 'untimed' : first.startedAt < onsetMs - 500 ? 'early' : first.startedAt <= onsetMs + 3000 ? 'timely' : 'late';
    const row = { id: clip.sample_id, source: clip.source, fall, onset: m.onset, event: first ? first.startedAt / 1000 : null, outcome };
    clips.push(row);
    add('all', row);
    add(`source:${clip.source}`, row);
    if (m.view) add(`view:${clip.source}:${m.view}`, row);
    if (!fall && m.label) add(`negative:${clip.source}:${m.label}`, row);
  }
}
writeFileSync(outPath, JSON.stringify({ lib, options: options ?? {}, groups, clips }, null, 1));
for (const [key, g] of Object.entries(groups)) {
  if (key === 'all' || key.startsWith('source:')) {
    console.log(`${key.padEnd(24)} falls ${g.caught}/${g.falls} within3s ${g.timely}/${g.timed} early ${g.early} alarms ${g.alarms}/${g.negatives}`);
  }
}

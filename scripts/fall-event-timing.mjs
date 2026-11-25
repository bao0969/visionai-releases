/** Fall event timing against published onsets (sealed protocol, amendment 1).
 * node --experimental-strip-types scripts/fall-event-timing.mjs <replay.jsonl> <model.json> <split> <manifest.jsonl>...
 * Timely: first `falling` event starts in [onset - 0.5 s, onset + 3 s].
 * Early: first event starts before onset - 0.5 s. Late/never otherwise. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// VISIONAI_ACTION_LIB points at another copy of lib/ai (e.g. an older revision) to time it instead.
const lib = process.env.VISIONAI_ACTION_LIB ? pathToFileURL(resolve(process.env.VISIONAI_ACTION_LIB)).href + '/' : new URL('../lib/ai/', import.meta.url).href;
const { ActionShadow } = await import(lib + 'action-shadow.ts');
const { parseActionModel } = await import(lib + 'action-model.ts');

const [replay, modelPath, split, ...manifests] = process.argv.slice(2);
const model = parseActionModel(JSON.parse(readFileSync(modelPath, 'utf8')));
const onsets = new Map();
const estimated = new Set();
for (const path of manifests) {
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const segment = (row.segments ?? []).find((s) => s.label === 'falling');
    const onset = row.first_fall_s ?? segment?.start_s ?? null;
    if (onset !== null && onset !== undefined) onsets.set(row.sample_id, onset);
    if (row.onset === 'estimated-from-pose') estimated.add(row.sample_id);
  }
}
const bySource = {};
for (const line of readFileSync(replay, 'utf8').trim().split('\n')) {
  const clip = JSON.parse(line);
  if (clip.split !== split || clip.truth !== 'falling' || !onsets.has(clip.sample_id)) continue;
  let now = 0;
  const engine = new ActionShadow(model, () => now);
  for (const frame of clip.frames) { now = frame.captureTimeMs; engine.observe(frame.captureTimeMs, frame.observations); }
  const first = engine.summary().recent.find((event) => event.kind === 'falling');
  const onsetMs = onsets.get(clip.sample_id) * 1000;
  const outcome = !first ? 'missed' : first.startedAt < onsetMs - 500 ? 'early' : first.startedAt <= onsetMs + 3000 ? 'timely' : 'late';
  const key = `${clip.source}${estimated.has(clip.sample_id) ? ' (estimated onsets)' : ''}`;
  const s = bySource[key] ??= { falls_with_onset: 0, timely: 0, early: 0, late: 0, missed: 0, delays_s: [] };
  s.falls_with_onset += 1;
  s[outcome] += 1;
  if (first) s.delays_s.push(+((first.startedAt - onsetMs) / 1000).toFixed(2));
}
for (const s of Object.values(bySource)) {
  s.timely_rate = +(s.timely / s.falls_with_onset).toFixed(4);
  const d = [...s.delays_s].sort((a, b) => a - b);
  s.median_delay_s = d.length ? d[Math.floor(d.length / 2)] : null;
  delete s.delays_s;
}
console.log(JSON.stringify({ split, by_source: bySource }, null, 1));

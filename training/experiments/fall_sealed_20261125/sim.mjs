// Fast decision-rule simulator over a replay split (validation only).
// Computes per scoring: stage-1 fall prob (exact TS features/model) and posture
// evidence over a longer history, then evaluates rule variants.
import { readFileSync, writeFileSync } from 'node:fs';
const root = new URL('../../../lib/ai/', import.meta.url).href;
const { actionWindowFeatures, ACTION_WINDOW_S } = await import(root + 'action-features.ts');
const { predictActionProba, parseActionModel } = await import(root + 'action-model.ts');
const { actionMotionEvidence } = await import(root + 'action-motion.ts');
const [input, modelPath, split = 'val', cacheOut] = process.argv.slice(2);
const model = parseActionModel(JSON.parse(readFileSync(modelPath, 'utf8')));
const fi = model.classes.indexOf('falling');
const V = 0.3, J = [0, 11, 12, 23, 24, 25, 26, 27, 28];
function posture(p) {
  if (!p || ![11, 12, 23, 24].every((j) => p[j][2] >= V)) return null;
  const sh = [(p[11][0] + p[12][0]) / 2, (p[11][1] + p[12][1]) / 2], hip = [(p[23][0] + p[24][0]) / 2, (p[23][1] + p[24][1]) / 2];
  const torso = Math.hypot(sh[0] - hip[0], sh[1] - hip[1]);
  const tilt = Math.acos(Math.max(-1, Math.min(1, -(sh[1] - hip[1]) / Math.max(1e-6, torso)))) * 180 / Math.PI;
  const vis = J.filter((j) => p[j][2] >= V), xs = vis.map((j) => p[j][0]), ys = vis.map((j) => p[j][1]);
  const w = Math.max(1, Math.max(...xs) - Math.min(...xs)), h = Math.max(1, Math.max(...ys) - Math.min(...ys));
  return { tilt, aspect: h / w, hipY: hip[1], headY: p[0][2] >= V ? p[0][1] : sh[1], ext: Math.max(w, h), h };
}
const clips = [];
for (const line of readFileSync(input, 'utf8').trim().split('\n')) {
  const clip = JSON.parse(line);
  if (clip.split !== split) continue;
  const tracks = [];
  for (const slot of [0, 1]) {
    const hist = []; const steps = [];
    for (const f of clip.frames) {
      const t = f.captureTimeMs / 1000, sk = f.observations[slot]?.skeleton ?? null;
      hist.push({ t, sk, post: posture(sk) });
      if (!sk) { steps.push({ t, p: null }); continue; }
      const own = hist.filter((h) => h.t > t - ACTION_WINDOW_S - 1e-9).map((h) => ({ t: h.t, slots: [h.sk, null] }));
      const feats = actionWindowFeatures(own);
      const p = feats ? predictActionProba(model, feats)[fi] : null;
      const motion = feats ? actionMotionEvidence(own).fallTransition : false;
      const long = hist.filter((h) => h.t > t - 6 - 1e-9 && h.post).map((h) => ({ t: h.t, ...h.post }));
      steps.push({ t, p, motion, long });
    }
    tracks.push(steps);
  }
  clips.push({ id: clip.sample_id, source: clip.source, truth: clip.truth, tracks });
}
if (cacheOut) writeFileSync(cacheOut, JSON.stringify(clips));

const upright = (s, maxTilt) => s.tilt <= maxTilt;
const down = (s, minTilt, maxAspect) => s.tilt >= minTilt || s.aspect <= maxAspect;
function transition(long, now, o) {
  // upright sample then a down sample within o.maxGap s, latest down sample within o.recent s of now
  const ups = long.filter((s) => upright(s, o.upTilt));
  const downs = long.filter((s) => down(s, o.downTilt, o.downAspect));
  if (!ups.length || !downs.length) return false;
  const lastDown = downs[downs.length - 1];
  if (now - lastDown.t > o.recent) return false;
  for (const u of ups) for (const d of downs) {
    if (d.t > u.t && d.t - u.t <= o.maxGap) {
      const drop = (d.hipY - u.hipY) / Math.max(1, u.h);
      const headDrop = (d.headY - u.headY) / Math.max(1, u.h);
      if (headDrop >= o.minHeadDrop) return true;
    }
  }
  return false;
}
function decide(clip, o) {
  for (const steps of clip.tracks) {
    let run = 0, lastT = -1e9, motionAt = -1e9;
    for (const s of steps) {
      if (s.p === null) { run = 0; continue; }
      if (s.motion) motionAt = s.t;
      const gate = o.gate === 'old' ? s.t - motionAt <= 1.2
        : o.gate === 'none' ? true
          : o.gate === 'trans' ? transition(s.long, s.t, o)
            : (s.t - motionAt <= 1.2) || transition(s.long, s.t, o);
      if (s.p >= o.th && gate) { run = (s.t - lastT <= 1.2) ? run + 1 : 1; lastT = s.t; if (run >= o.runs) return true; }
      else run = 0;
    }
  }
  return false;
}
export function evaluate(o) {
  const falls = clips.filter((c) => c.truth === 'falling'), neg = clips.filter((c) => c.truth !== 'falling');
  const tp = falls.filter((c) => decide(c, o)).length, fp = neg.filter((c) => decide(c, o));
  return { tp, falls: falls.length, fp: fp.length, neg: neg.length, fpIds: fp.map((c) => c.id) };
}
const grid = [];
for (const gate of ['old', 'none', 'trans', 'either']) for (const th of [0.5, 0.7, 0.8, 0.9, 0.95]) for (const runs of [1, 2])
  for (const [upTilt, downTilt, downAspect, maxGap, recent, minHeadDrop] of (gate === 'old' || gate === 'none') ? [[0, 0, 0, 0, 0, 0]]
    : [[30, 55, 0.9, 2.5, 1.5, 0.25], [35, 50, 1.0, 3.0, 2.0, 0.2], [30, 60, 0.8, 2.0, 1.5, 0.3], [35, 55, 1.0, 3.5, 2.0, 0.3]]) {
    const o = { gate, th, runs, upTilt, downTilt, downAspect, maxGap, recent, minHeadDrop };
    const r = evaluate(o);
    grid.push({ ...o, ...r });
  }
grid.sort((a, b) => b.tp - a.tp || a.fp - b.fp);
for (const r of grid.filter((r) => r.fp <= Math.floor(0.02 * r.neg)).slice(0, 15)) {
  console.log(JSON.stringify({ ...r, fpIds: r.fpIds.slice(0, 4) }));
}

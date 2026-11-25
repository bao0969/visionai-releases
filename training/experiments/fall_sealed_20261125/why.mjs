import { readFileSync } from 'node:fs';
const root = new URL('../../../lib/ai/', import.meta.url).href;
const { actionWindowFeatures, ACTION_WINDOW_S } = await import(root + 'action-features.ts');
const { predictActionProba, parseActionModel } = await import(root + 'action-model.ts');
const { actionMotionEvidence } = await import(root + 'action-motion.ts');
const { ActionShadow } = await import(root + 'action-shadow.ts');
const [input, modelPath, split = 'val'] = process.argv.slice(2);
const model = parseActionModel(JSON.parse(readFileSync(modelPath, 'utf8')));
const fi = model.classes.indexOf('falling'), th = model.thresholds.falling;
const cats = {};
for (const line of readFileSync(input, 'utf8').trim().split('\n')) {
  const clip = JSON.parse(line);
  if (clip.split !== split || clip.truth !== 'falling') continue;
  const e = new ActionShadow(model, () => 0);
  for (const f of clip.frames) e.observe(f.captureTimeMs, f.observations);
  if (e.summary().events.falling > 0) continue;
  let maxP = 0, motion = false, both = false, windows = 0;
  for (const slot of [0, 1]) {
    const hist = []; let lastMotion = -1e9;
    for (const f of clip.frames) {
      const t = f.captureTimeMs / 1000, sk = f.observations[slot]?.skeleton ?? null;
      hist.push({ t, sk });
      if (!sk) continue;
      const own = hist.filter((h) => h.t > t - ACTION_WINDOW_S - 1e-9).map((h) => ({ t: h.t, slots: [h.sk, null] }));
      const feats = actionWindowFeatures(own); if (!feats) continue; windows++;
      const p = predictActionProba(model, feats)[fi]; maxP = Math.max(maxP, p);
      if (actionMotionEvidence(own).fallTransition) { motion = true; lastMotion = t; }
      if (p >= th && t - lastMotion <= 1.2) both = true;
    }
  }
  const cat = windows === 0 ? 'no-windows' : maxP < th ? (motion ? 'score-low(motion ok)' : 'score-low+no-motion') : !motion ? 'no-motion(score ok)' : both ? 'confirmation' : 'not-coincident';
  (cats[cat] ??= []).push(`${clip.sample_id}:${maxP.toFixed(2)}`);
}
for (const [k, v] of Object.entries(cats)) console.log(k, v.length, v.slice(0, 12).join(' '));

/** Exact offline trial runtime replay. Calibration reads validation only.
 * node --experimental-strip-types scripts/evaluate-action-runtime.mjs
 *   --input work/pose-replay.jsonl --model public/models/action-shadow/model.json
 *   --out reports/runtime.json [--calibrate]
 * Optional historical comparison: --baseline-model old.json --baseline-module /path/action-shadow.ts
 * Export the historical action-{shadow,model,features}.ts together from its git revision.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { ActionShadow } from '../lib/ai/action-shadow.ts';
import { parseActionModel } from '../lib/ai/action-model.ts';

const { values: args } = parseArgs({ options: {
  input: {type:'string'}, model: {type:'string'}, out: {type:'string'}, calibrate: {type:'boolean'},
  'baseline-model': {type:'string'}, 'baseline-module': {type:'string'},
  'max-fpr': {type:'string',default:'0'},
  'tie': {type:'string',default:'highest'}, 'min-threshold': {type:'string',default:'0.8'},
}});
if (!args.input || !args.model || !args.out) throw new Error('--input, --model and --out required');
const modelBytes = readFileSync(args.model);
const raw = JSON.parse(modelBytes), model = parseActionModel(raw);
const clips = readFileSync(args.input,'utf8').trim().split('\n').map(JSON.parse);
const targets = model.danger_classes;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const metadata = {model_sha256:sha(modelBytes),input_sha256:sha(readFileSync(args.input)),
  pose_sampling:'browser draw 0, seed 20261028; all pose runs, all present slots; no simulated tracking loss',
  runtime_sha256:Object.fromEntries(['shadow','features','model','motion'].map(name=>[name,
    sha(readFileSync(new URL(`../lib/ai/action-${name}.ts`,import.meta.url)))]))};
function observe(Engine, model, clip) {
  const engine = new Engine(model,()=>0);
  for (const frame of clip.frames) engine.observe(frame.captureTimeMs,frame.observations);
  return engine.summary();
}
function metric(rows, version, kind) {
  const scored=rows.filter(r=>r.windows>0), pos=scored.filter(r=>r.truth===kind), neg=scored.filter(r=>r.truth!==kind);
  return {positives:pos.length,tp:pos.filter(r=>r[version][kind]>0).length,negatives:neg.length,
    fp:neg.filter(r=>r[version][kind]>0).length,unscorable:rows.length-scored.length,
    false_by_class:Object.fromEntries([...new Set(neg.map(r=>r.truth))].sort().map(c=>[c,
      `${neg.filter(r=>r.truth===c&&r[version][kind]>0).length}/${neg.filter(r=>r.truth===c).length}`]))};
}
let report;
if (args.calibrate) {
  const validation=clips.filter(r=>r.split==='val');
  if (!validation.length) throw new Error('No validation clips');
  const maxFpr=Number(args['max-fpr']);
  if (!Number.isFinite(maxFpr) || maxFpr<0 || maxFpr>=1) throw new Error('Invalid --max-fpr');
  const minThreshold=Number(args['min-threshold']);
  if (!Number.isFinite(minThreshold) || minThreshold<=0 || minThreshold>=1
    || !['lowest','highest'].includes(args.tie)) throw new Error('Invalid threshold policy');
  const candidates=[0.5,0.6,0.7,0.8,0.85,0.9,0.95,0.975,0.99,0.995,0.999].filter(t=>t>=minThreshold),results={},chosen={};
  for (const kind of targets) {
    results[kind]=candidates.map(threshold=>{
      const current=parseActionModel({...raw,thresholds:{...raw.thresholds,[kind]:threshold}});
      const rows=validation.map(clip=>{
        const result=observe(ActionShadow,current,clip);
        return {...clip,windows:result.windowsScored,after:result.events};
      });
      return {threshold,...metric(rows,'after',kind)};
    });
    const selected=results[kind].filter(r=>r.fp<=maxFpr*r.negatives).sort((a,b)=>b.tp-a.tp||a.fp-b.fp
      || (args.tie==='lowest'?a.threshold-b.threshold:b.threshold-a.threshold))[0];
    if (!selected || !selected.positives || !selected.negatives) throw new Error(`Cannot calibrate ${kind}`);
    chosen[kind]=selected.threshold;
  }
  report={metadata,split:'validation_only',max_false_positive_rate:maxFpr,
    min_threshold:minThreshold,tie:args.tie,
    policy:`maximize clip recall under validation false-positive cap; ties fewer false clips, then ${args.tie} threshold`,candidates,results,chosen};
} else {
  let Before,old;
  if (args['baseline-model'] || args['baseline-module']) {
    if (!args['baseline-model'] || !args['baseline-module']) throw new Error('Both baseline arguments required');
    Before=(await import(pathToFileURL(resolve(args['baseline-module'])))).ActionShadow;
    const oldBytes=readFileSync(args['baseline-model']);old=JSON.parse(oldBytes);
    metadata.baseline_model_sha256=sha(oldBytes);
    metadata.baseline_module_sha256=sha(readFileSync(args['baseline-module']));
  }
  const rows=clips.filter(r=>r.split!=='train').map(clip=>{
    const result=observe(ActionShadow,model,clip);
    const {frames,...info}=clip;void frames;
    return {...info,windows:result.windowsScored,after:result.events,
      ...(Before?{before:observe(Before,old,clip).events}:{})};
  });
  const group=selected=>Object.fromEntries(targets.map(kind=>[kind,
    {after:metric(selected,'after',kind),...(Before&&old.danger_classes.includes(kind)?{before:metric(selected,'before',kind)}:{})}]));
  const summary=Object.fromEntries(['val','test','benchmark'].map(split=>[split,group(rows.filter(r=>r.split===split))]));
  const benchmark_by_source=Object.fromEntries([...new Set(rows.filter(r=>r.split==='benchmark').map(r=>r.source))]
    .map(source=>[source,group(rows.filter(r=>r.split==='benchmark'&&r.source===source))]));
  report={metadata,summary,benchmark_by_source,clips:rows};
}
writeFileSync(args.out,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(args.calibrate?report.chosen:report.summary,null,2));

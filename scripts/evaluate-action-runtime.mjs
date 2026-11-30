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
  'fall-preview': {type:'boolean'}, 'fall-deadline-s': {type:'string',default:'3'},
  'max-fpr': {type:'string',default:'0'},
  'tie': {type:'string',default:'highest'}, 'min-threshold': {type:'string',default:'0.8'},
}});
if (!args.input || !args.model || !args.out) throw new Error('--input, --model and --out required');
const modelBytes = readFileSync(args.model);
const raw = JSON.parse(modelBytes), model = parseActionModel(raw);
const clips = readFileSync(args.input,'utf8').trim().split('\n').map(JSON.parse);
const targets = model.danger_classes;
const fallDeadlineS = Number(args['fall-deadline-s']);
if (!Number.isFinite(fallDeadlineS) || fallDeadlineS <= 0) throw new Error('Invalid --fall-deadline-s');
const fallPreview = args['fall-preview'] ?? false;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const metadata = {model_sha256:sha(modelBytes),input_sha256:sha(readFileSync(args.input)),
  fall_preview:fallPreview,fall_deadline_s:fallDeadlineS,
  pose_sampling:'browser draw 0, seed 20261028; all pose runs, all present slots; no simulated tracking loss',
  runtime_sha256:Object.fromEntries(['shadow','features','model','motion'].map(name=>[name,
    sha(readFileSync(new URL(`../lib/ai/action-${name}.ts`,import.meta.url)))]))};
function observe(Engine, model, clip) {
  let timeMs = 0;
  const engine = new Engine(model,()=>timeMs,{fallPreview});
  const fallStarts = [];
  let fallCount = 0;
  for (const frame of clip.frames) {
    timeMs = frame.captureTimeMs;
    engine.observe(timeMs,frame.observations);
    const {events} = engine.summary();
    if (events.falling > fallCount) fallStarts.push(timeMs / 1000);
    fallCount = events.falling;
  }
  return {...engine.summary(),fallStarts};
}
function fallTiming(rows, version) {
  const positive = rows.filter(r=>r.truth==='falling');
  const timed = positive.filter(r=>Number.isFinite(r.first_fall_s)&&r.first_fall_s>=0);
  const negative = rows.filter(r=>r.truth!=='falling');
  const starts = row=>row[`${version}_fall_starts_s`];
  const delays = timed.flatMap(r=>{
    const match = starts(r).find(t=>t>=r.first_fall_s&&t<=r.first_fall_s+fallDeadlineS);
    return match === undefined ? [] : [match-r.first_fall_s];
  }).sort((a,b)=>a-b);
  const percentile = p=>delays.length ? delays[Math.ceil(delays.length*p)-1] : null;
  return {timed_positives:timed.length,unknown_onset:positive.length-timed.length,
    detected_on_time:delays.length,missed_deadline:timed.length-delays.length,
    recall_on_time:timed.length ? delays.length/timed.length : null,
    early_alarm_clips:timed.filter(r=>starts(r).some(t=>t<r.first_fall_s)).length,
    detected_positive_clips:positive.filter(r=>starts(r).length>0).length,total_positive_clips:positive.length,
    false_alarm_clips:negative.filter(r=>starts(r).length>0).length,total_negative_clips:negative.length,
    no_model_windows:rows.filter(r=>!r[`${version}_windows`]).length,
    missing_pose_cache:rows.filter(r=>r.pose_cache_available===false).length,
    latency_p50_s:percentile(0.5),latency_p95_s:percentile(0.95)};
}
function metric(rows, version, kind) {
  const scored=rows.filter(r=>(r[`${version}_windows`]??r.windows)>0||r[version][kind]>0);
  const pos=scored.filter(r=>r.truth===kind), neg=scored.filter(r=>r.truth!==kind);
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
        return {...clip,windows:result.windowsScored,after:result.events,after_windows:result.windowsScored,
          after_fall_starts_s:result.fallStarts};
      });
      return {threshold,...metric(rows,'after',kind),...(kind==='falling'?{timing:fallTiming(rows,'after')}:{})};
    });
    const negativeCount=r=>r.timing?.total_negative_clips??r.negatives;
    const positiveCount=r=>r.timing?.total_positive_clips??r.positives;
    const hits=r=>r.timing?.timed_positives ? r.timing.detected_on_time : r.tp;
    const selected=results[kind].filter(r=>r.fp<=maxFpr*negativeCount(r)).sort((a,b)=>hits(b)-hits(a)||a.fp-b.fp
       || (args.tie==='lowest'?a.threshold-b.threshold:b.threshold-a.threshold))[0];
    if (!selected || !positiveCount(selected) || !negativeCount(selected) || !selected.positives || !selected.negatives) {
      throw new Error(`Cannot calibrate ${kind} without scored positive and negative clips`);
    }
    chosen[kind]=selected.threshold;
  }
  report={metadata,split:'validation_only',max_false_positive_rate:maxFpr,
    min_threshold:minThreshold,tie:args.tie,
    policy:`maximize recall within ${fallDeadlineS} s when fall onset is known, otherwise clip recall; cap validation false positives; ties fewer false clips, then ${args.tie} threshold`,candidates,results,chosen};
} else {
  let Before,old;
  if (args['baseline-model'] || args['baseline-module']) {
    if (!args['baseline-model']) throw new Error('--baseline-model required with --baseline-module');
    Before=args['baseline-module'] ? (await import(pathToFileURL(resolve(args['baseline-module'])))).ActionShadow : ActionShadow;
    const oldBytes=readFileSync(args['baseline-model']);
    old=JSON.parse(oldBytes);
    if (Before===ActionShadow) old=parseActionModel(old);
    metadata.baseline_model_sha256=sha(oldBytes);
    metadata.baseline_module_sha256=args['baseline-module']
      ? sha(readFileSync(args['baseline-module'])) : metadata.runtime_sha256.shadow;
  }
  const rows=clips.filter(r=>r.split!=='train').map(clip=>{
    const result=observe(ActionShadow,model,clip);
    const {frames,...info}=clip;void frames;
    const baseline=Before?observe(Before,old,clip):null;
    return {...info,windows:result.windowsScored,after:result.events,after_windows:result.windowsScored,
      after_fall_starts_s:result.fallStarts,
      ...(baseline?{before:baseline.events,before_windows:baseline.windowsScored,before_fall_starts_s:baseline.fallStarts}:{})};
  });
  const metrics=(selected,version,kind)=>({ ...metric(selected,version,kind),
    ...(kind==='falling'?{timing:fallTiming(selected,version)}:{}) });
  const group=selected=>Object.fromEntries(targets.map(kind=>[kind,
    {after:metrics(selected,'after',kind),...(Before&&old.danger_classes.includes(kind)?{before:metrics(selected,'before',kind)}:{})}]));
  const summary=Object.fromEntries(['val','test','benchmark'].map(split=>[split,group(rows.filter(r=>r.split===split))]));
  const benchmark_by_source=Object.fromEntries([...new Set(rows.filter(r=>r.split==='benchmark').map(r=>r.source))]
    .map(source=>[source,group(rows.filter(r=>r.split==='benchmark'&&r.source===source))]));
  report={metadata,summary,benchmark_by_source,clips:rows};
}
writeFileSync(args.out,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(args.calibrate?report.chosen:report.summary,null,2));

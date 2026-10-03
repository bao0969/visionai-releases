// Score posture policies on POLAR through the production TypeScript functions
// (inferCoarsePosture, classifyPosePosture, fusePosture), from the JSONL written
// by training/polar_posture_extract.py. "PRODUCTION fusePosture" is the rule the
// dashboard runs; the other rows are the alternatives it was chosen against.
//
// Usage: node --experimental-strip-types scripts/score-polar-posture.ts <repo> <jsonl>...
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const repo = process.argv[2];
const files = process.argv.slice(3);
const vision = await import(pathToFileURL(`${repo}/app/vision-base.ts`).href);
const posePosture = await import(pathToFileURL(`${repo}/lib/ai/pose-posture.ts`).href);
const fusion = await import(pathToFileURL(`${repo}/lib/ai/posture-fusion.ts`).href);

type Rec = {
  split: string; image: string; width: number; height: number; labels: string[];
  detected: boolean; box?: number[]; score?: number; boxPosture?: string; targetable?: boolean;
  landmarks?: number[][] | null;
};
type P = 'sitting' | 'standing' | 'unknown';

function truthOf(labels: string[]): 'sit' | 'stand' | 'other' {
  if (labels.includes('sit')) return 'sit';
  if (labels.includes('stand') || labels.includes('walk')) return 'stand';
  return 'other';
}

const records: Rec[] = files.flatMap((file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));

type Row = { split: string; truth: 'sit' | 'stand' | 'other'; box: P; pose: P; poseReason: string; targetable: boolean; clipped: boolean; verdict: unknown };
const rows: Row[] = [];
let parityMismatch = 0;
const undetected: Record<string, number> = {};
for (const rec of records) {
  const truth = truthOf(rec.labels);
  if (!rec.detected || !rec.box) { undetected[truth] = (undetected[truth] ?? 0) + 1; continue; }
  const frame = { width: rec.width, height: rec.height };
  const [x1, y1, x2, y2] = rec.box;
  const det = { x1, y1, x2, y2, score: rec.score ?? 0, classId: 0, label: 'person', group: 'posture' };
  const box = vision.inferCoarsePosture([det], 2.3, frame)[0].posture as P;
  if (box !== rec.boxPosture) parityMismatch += 1;
  const lms = rec.landmarks?.map(([x, y, visibility]) => ({ x, y, visibility })) ?? null;
  const verdict = lms ? posePosture.classifyPosePosture(lms, frame, { x1, y1, x2, y2 }) : { posture: 'unknown', reason: 'no-pose-found' };
  const clipped = x1 <= 0 || y1 <= 0 || x2 >= rec.width || y2 >= rec.height;
  rows.push({ split: rec.split, truth, box, pose: verdict.posture, poseReason: verdict.reason, targetable: !!rec.targetable, clipped, verdict });
}

type Policy = (row: Row) => P;
const policies: Record<string, Policy> = {
  box: (r) => r.box,
  pose: (r) => r.pose,
  'pose>box': (r) => (r.pose !== 'unknown' ? r.pose : r.box),
  'pose>box (targetable only)': (r) => (r.targetable && r.pose !== 'unknown' ? r.pose : r.box),
  'pose veto sit only': (r) => (r.box === 'sitting' && r.pose === 'standing' ? 'standing' : r.box),
  'PRODUCTION fusePosture': (r) => fusion.fusePosture(r.box, { verdict: r.verdict, observedAt: 0 }, 0).posture,
  'fuse + ambiguous/sides→unknown': (r) => (r.pose === 'unknown' && ['ambiguous-leg-angle', 'sides-disagree'].includes(r.poseReason)
    ? 'unknown' : fusion.fusePosture(r.box, { verdict: r.verdict, observedAt: 0 }, 0).posture),
};

function score(subset: Row[], policy: Policy) {
  const m: Record<string, Record<P, number>> = {};
  for (const t of ['sit', 'stand', 'other']) m[t] = { sitting: 0, standing: 0, unknown: 0 };
  for (const r of subset) m[r.truth][policy(r)] += 1;
  const n = (t: string) => m[t].sitting + m[t].standing + m[t].unknown;
  const pct = (a: number, b: number) => (b ? `${(100 * a / b).toFixed(1)}%` : 'n/a');
  const decidedSitStand = m.sit.sitting + m.sit.standing + m.stand.sitting + m.stand.standing;
  return {
    'sit→sitting (recall)': pct(m.sit.sitting, n('sit')),
    'sit→standing': pct(m.sit.standing, n('sit')),
    'stand→sitting': pct(m.stand.sitting, n('stand')),
    'stand→standing': pct(m.stand.standing, n('stand')),
    'other→sitting': pct(m.other.sitting, n('other')),
    'sitting precision': pct(m.sit.sitting, m.sit.sitting + m.stand.sitting + m.other.sitting),
    'acc on decided sit/stand': pct(m.sit.sitting + m.stand.standing, decidedSitStand),
    'coverage sit/stand': pct(decidedSitStand, n('sit') + n('stand')),
    counts: `sit ${n('sit')} stand ${n('stand')} other ${n('other')}`,
  };
}

console.log(`records ${records.length}, scored ${rows.length}, box parity mismatches ${parityMismatch}, undetected`, undetected);
for (const split of [...new Set(rows.map((r) => r.split))].sort()) {
  const subset = rows.filter((r) => r.split === split);
  console.log(`\n=== ${split} ===`);
  const table: Record<string, unknown> = {};
  for (const [name, policy] of Object.entries(policies)) table[name] = score(subset, policy);
  console.table(table);
  // Where pose had no opinion, why — and what the box said there.
  const reasons: Record<string, { n: number; sit: number; stand: number; other: number; boxSitOnStand: number }> = {};
  for (const r of subset.filter((row) => row.pose === 'unknown')) {
    const e = reasons[r.poseReason] ??= { n: 0, sit: 0, stand: 0, other: 0, boxSitOnStand: 0 };
    e.n += 1; e[r.truth] += 1;
    if (r.truth === 'stand' && r.box === 'sitting') e.boxSitOnStand += 1;
  }
  console.table(reasons);
  const clippedRows = subset.filter((r) => r.clipped);
  console.log(`clipped boxes: ${clippedRows.length}`);
}

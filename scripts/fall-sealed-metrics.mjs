/** Sealed-protocol fall metrics from an evaluate-action-runtime replay report.
 * reports/fall-sealed-protocol-20261125.md: primary recall counts unscorable
 * fall clips as missed; false-clip rate is over all non-fall clips.
 * node scripts/fall-sealed-metrics.mjs <runtime-replay.json> [split] [--clips]
 */
import { readFileSync } from 'node:fs';

const [file, split = 'val', flag] = process.argv.slice(2);
const report = JSON.parse(readFileSync(file, 'utf8'));
const rows = report.clips.filter((c) => c.split === split);
const fired = (c) => (c.after?.falling ?? 0) > 0;

function metrics(set) {
  const falls = set.filter((c) => c.truth === 'falling');
  const negatives = set.filter((c) => c.truth !== 'falling');
  const scorableFalls = falls.filter((c) => c.windows > 0);
  const caught = falls.filter(fired).length;
  const falseClips = negatives.filter(fired);
  return {
    fall_clips: falls.length,
    caught,
    recall: falls.length ? +(caught / falls.length).toFixed(4) : null,
    scorable_fall_clips: scorableFalls.length,
    scorable_recall: scorableFalls.length ? +(caught / scorableFalls.length).toFixed(4) : null,
    negative_clips: negatives.length,
    unscorable_negatives: negatives.filter((c) => c.windows === 0).length,
    false_clips: falseClips.length,
    false_rate: negatives.length ? +(falseClips.length / negatives.length).toFixed(4) : null,
    false_by_class: Object.fromEntries([...new Set(falseClips.map((c) => c.truth))].map((t) => [t, falseClips.filter((c) => c.truth === t).length])),
  };
}

const sources = [...new Set(rows.map((c) => c.source))].sort();
const out = { split, overall: metrics(rows), by_source: Object.fromEntries(sources.map((s) => [s, metrics(rows.filter((c) => c.source === s))])) };
if (flag === '--clips') {
  out.missed_falls = rows.filter((c) => c.truth === 'falling' && !fired(c)).map((c) => `${c.sample_id} (windows ${c.windows})`);
  out.false_clips = rows.filter((c) => c.truth !== 'falling' && fired(c)).map((c) => `${c.sample_id} [${c.truth}]`);
}
console.log(JSON.stringify(out, null, 1));

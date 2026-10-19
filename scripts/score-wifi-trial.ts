/** Recompute the downloaded operator-labelled trial. No training or release qualification. */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { scoreRecognitionTrial, type RecognitionTrial } from '../app/wifi-recognition-trial.ts';

const path = process.argv[2];
if (!path) throw new Error('Usage: node --experimental-strip-types scripts/score-wifi-trial.ts <wifi-trial.json>');
const bytes = Buffer.from(readFileSync(path));
if (bytes.length > 8 * 1024 * 1024) throw new Error('Trial exceeds 8 MiB.');
const trial = JSON.parse(bytes.toString('utf8')) as RecognitionTrial;
if (trial.version !== 1 || trial.truthSource !== 'operator' || !Array.isArray(trial.marks)
  || !Array.isArray(trial.observations) || !Array.isArray(trial.batches)
  || !Number.isFinite(trial.startedAt) || !Number.isFinite(trial.endedAt)) throw new Error('Not a completed operator-labelled trial.');
console.log(JSON.stringify({ sha256: createHash('sha256').update(bytes).digest('hex'),
  ...scoreRecognitionTrial(trial) }, null, 2));

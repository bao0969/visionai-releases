/**
 * Score a recorded clip through the production decision core.
 *
 * Two inputs, both produced outside this script:
 *   --detections  JSONL from `training/offline_coco_adapter.py --detections-out`
 *                 (one line per frame: boxes, scores, raw posture)
 *   --truth       JSON with the behaviours that actually happen, as intervals
 *
 * It then runs lib/replay/replay.ts, which drives the same modules the browser
 * drives, and writes the report from lib/replay/metrics.ts.
 *
 * Exit code is 1 when the run does not support a deployment decision — no ground
 * truth, no frames, zero duration — so this cannot be wired into a release gate
 * and quietly pass on an empty corpus.
 *
 * Example:
 *   node --experimental-strip-types scripts/replay-benchmark.ts \
 *     --detections reports/detections.jsonl \
 *     --truth datasets/golden-cctv/events.json \
 *     --out reports/replay-benchmark.json
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { scoreReplay, type GroundTruthEvent } from '../lib/replay/metrics.ts';
import { replayManifest, type ReplayFrame, type ReplayPerson } from '../lib/replay/replay.ts';
import type { BehaviorKind } from '../lib/ai/decision-engine.ts';

type Argv = Record<string, string | undefined>;

function parseArgs(argv: readonly string[]): Argv {
  const parsed: Argv = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      parsed[key] = 'true';
    } else {
      parsed[key] = next;
      index += 1;
    }
  }
  return parsed;
}

type DetectionLine = {
  sample_id: string;
  video_id?: string;
  session_id?: string;
  camera_id?: string;
  timestamp_ms: number;
  frame_width: number;
  frame_height: number;
  people: Array<{ bbox: [number, number, number, number]; score: number; posture?: string; truth_posture?: string; truth_track_id?: string }>;
  phones: Array<{ bbox: [number, number, number, number]; score: number }>;
  knives: Array<{ bbox: [number, number, number, number]; score: number }>;
  conditions?: { distance?: string; occlusion?: string; lighting?: string };
  quality?: { compromised: boolean; reason: string };
};

function readJsonl(path: string): DetectionLine[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as DetectionLine);
}

const POSTURES = new Set(['sitting', 'standing', 'unknown']);
const asPosture = (value: string | undefined): ReplayPerson['posture'] =>
  (value && POSTURES.has(value) ? value : 'unknown') as ReplayPerson['posture'];

function toReplayFrames(lines: readonly DetectionLine[]): ReplayFrame[] {
  return lines.map((line) => ({
    sampleId: line.sample_id,
    videoId: line.video_id ?? 'unknown-video',
    sessionId: line.session_id,
    cameraId: line.camera_id ?? 'unknown-camera',
    timestampMs: line.timestamp_ms,
    frameWidth: line.frame_width,
    frameHeight: line.frame_height,
    people: line.people.map((person) => ({
      bbox: person.bbox,
      score: person.score,
      posture: asPosture(person.posture),
      ...(person.truth_posture === undefined ? {} : { truthPosture: asPosture(person.truth_posture) }),
      ...(person.truth_track_id === undefined ? {} : { truthTrackId: person.truth_track_id }),
    })),
    phones: line.phones.map((phone) => ({ bbox: phone.bbox, score: phone.score })),
    knives: line.knives.map((knife) => ({ bbox: knife.bbox, score: knife.score })),
    conditions: line.conditions,
  }));
}

function main(): number {
  const args = parseArgs(process.argv.slice(2));
  if (!args.detections || !args.out) {
    console.error('Cần --detections <jsonl> và --out <json>. Xem phần đầu tệp này để biết ví dụ.');
    return 2;
  }
  const frames = toReplayFrames(readJsonl(args.detections));
  const truthPayload = args.truth
    ? JSON.parse(readFileSync(args.truth, 'utf8')) as { events?: GroundTruthEvent[]; annotatedBehaviors?: BehaviorKind[]; caveats?: string[] }
    : {};
  const groundTruth = truthPayload.events ?? [];
  const annotatedBehaviors = truthPayload.annotatedBehaviors ?? [];

  const { clips, totalDurationMs } = replayManifest(frames, {
    staleAfterMs: args['stale-after-ms'] ? Number(args['stale-after-ms']) : undefined,
    modelVersion: args['model-version'] ?? 'unrecorded',
    configVersion: args['config-version'] ?? 'unrecorded',
  });

  const blockers: string[] = [];
  if (!frames.length) blockers.push('no frames in the detections file');
  if (!groundTruth.length) blockers.push('no ground-truth events supplied, so precision and recall are undefined');
  if (!annotatedBehaviors.length) blockers.push('no annotated behaviours declared, so nothing could be scored');
  if (!totalDurationMs) blockers.push('total clip duration is zero, so per-camera-hour rates are undefined');

  const report = {
    status: blockers.length ? 'DATA_GAP' : 'BENCHMARKED',
    blockers,
    // Only a clean run may support promotion. Mirrors the rule the golden-CCTV
    // evaluator applies, so the two cannot disagree about what counts as evidence.
    promotable: blockers.length === 0,
    generatedAt: new Date().toISOString(),
    inputs: { detections: args.detections, truth: args.truth ?? null },
    modelVersion: args['model-version'] ?? null,
    configVersion: args['config-version'] ?? null,
    metrics: scoreReplay({
      clips,
      groundTruth,
      annotatedBehaviors,
      matchToleranceMs: args['match-tolerance-ms'] ? Number(args['match-tolerance-ms']) : undefined,
      caveats: [
        ...(truthPayload.caveats ?? []),
        'Detections come from training/offline_coco_adapter.py; tracking, association and all temporal '
        + 'confirmation are the production TypeScript modules, driven by lib/replay/replay.ts.',
      ],
    }),
    events: [...clips.values()].flatMap((clip) => clip.events),
  };

  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    status: report.status,
    promotable: report.promotable,
    out: args.out,
    clips: clips.size,
    frames: frames.length,
    cameraHours: Number(report.metrics.coverage.cameraHours.toFixed(4)),
    events: report.events.length,
    blockers,
  }, null, 2));
  return report.promotable ? 0 : 1;
}

process.exitCode = main();

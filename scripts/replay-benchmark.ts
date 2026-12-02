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
import type { FrameQualityReason } from '../app/behavior.ts';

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
  people: Array<{ bbox: [number, number, number, number]; score: number; posture?: string; truth_posture?: string; truth_track_id?: string;
    hands?: Array<Array<{ x: number; y: number }>> | null }>;
  phones: Array<{ bbox: [number, number, number, number]; score: number }>;
  knives: Array<{ bbox: [number, number, number, number]; score: number }>;
  knife_scan?: { frame_id: number; capture_time_ms: number; generation: number } | null;
  camera_generation?: number;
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
const QUALITY_REASONS = new Set(['ok', 'too-dark', 'overexposed', 'obstructed']);
const asPosture = (value: string | undefined): ReplayPerson['posture'] =>
  (value && POSTURES.has(value) ? value : 'unknown') as ReplayPerson['posture'];

function toReplayFrames(lines: readonly DetectionLine[]): ReplayFrame[] {
  for (const line of lines) {
    if (line.quality && (typeof line.quality.compromised !== 'boolean' || !QUALITY_REASONS.has(line.quality.reason)
        || line.quality.compromised === (line.quality.reason === 'ok'))) {
      throw new RangeError('Recorded quality must use a recognized reason consistent with compromised');
    }
  }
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
      ...(person.hands === undefined ? {} : { hands: person.hands }),
    })),
    phones: line.phones.map((phone) => ({ bbox: phone.bbox, score: phone.score })),
    knives: line.knives.map((knife) => ({ bbox: knife.bbox, score: knife.score })),
    knifeScan: line.knife_scan === undefined ? undefined : line.knife_scan === null ? null : {
      frameId: line.knife_scan.frame_id, captureTimeMs: line.knife_scan.capture_time_ms,
      generation: line.knife_scan.generation,
    },
    cameraGeneration: line.camera_generation,
    quality: line.quality ? { compromised: line.quality.compromised, reason: line.quality.reason as FrameQualityReason } : undefined,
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
  const knifeThreshold = args['knife-threshold'] === undefined
    ? JSON.parse(readFileSync(new URL('../public/models/manifest.json', import.meta.url), 'utf8')).knife.threshold
    : Number(args['knife-threshold']);
  if (typeof knifeThreshold !== 'number' || !Number.isFinite(knifeThreshold) || knifeThreshold <= 0 || knifeThreshold >= 1) {
    throw new RangeError('Knife threshold must be finite and strictly between 0 and 1');
  }

  const { clips, totalDurationMs } = replayManifest(frames, {
    staleAfterMs: args['stale-after-ms'] ? Number(args['stale-after-ms']) : undefined,
    modelVersion: args['model-version'] ?? 'unrecorded',
    configVersion: args['config-version'] ?? 'unrecorded',
    knifeThreshold,
  });

  const blockers: string[] = [];
  if (!frames.length) blockers.push('no frames in the detections file');
  if (!groundTruth.length) blockers.push('no ground-truth events supplied, so precision and recall are undefined');
  if (!annotatedBehaviors.length) blockers.push('no annotated behaviours declared, so nothing could be scored');
  if (!totalDurationMs) blockers.push('total clip duration is zero, so per-camera-hour rates are undefined');
  const clipResults = [...clips.values()];
  const knifeScanTimingRecorded = clipResults.length > 0 && clipResults.every((clip) => clip.knifeScanTimingRecorded);
  const knifeScanTimingMeasured = knifeScanTimingRecorded && clipResults.some((clip) => clip.knifeScanTimingMeasured);
  if (annotatedBehaviors.includes('knife_holder')) {
    if (!knifeScanTimingRecorded) {
      blockers.push('knife worker scan timing/identity was not recorded on every frame; per-frame simulation is not a live alert benchmark');
    } else if (!knifeScanTimingMeasured) {
      blockers.push('no usable knife worker scans were recorded across the supplied clips');
    }
  }

  const report = {
    status: blockers.length ? 'DATA_GAP' : 'BENCHMARKED',
    blockers,
    evidenceReady: blockers.length === 0,
    // This tool scores supplied detections. It cannot establish independent
    // data, detector/runtime parity or the deployment false-alarm limits.
    promotable: false,
    promotionStatus: 'NOT_EVALUATED',
    generatedAt: new Date().toISOString(),
    inputs: { detections: args.detections, truth: args.truth ?? null },
    modelVersion: args['model-version'] ?? null,
    configVersion: args['config-version'] ?? null,
    knifeThreshold,
    knifeScanTimingMeasured,
    scope: 'decision_core_replay',
    metrics: scoreReplay({
      clips,
      groundTruth,
      annotatedBehaviors,
      matchToleranceMs: args['match-tolerance-ms'] ? Number(args['match-tolerance-ms']) : undefined,
      caveats: [
        ...(truthPayload.caveats ?? []),
        'Production tracking, hand/box association, knife scan confirmation, phone-on-knife filtering and '
        + 'decision timers run in TypeScript. ONNX inference, crop selection and worker scheduling are input evidence, not simulated browser measurements.',
        ...(knifeScanTimingRecorded ? [] : ['Frames without worker metadata were treated as synchronous per-frame scans; this does not reproduce measured worker cadence or latency.']),
        'Input coverage and replay scores alone do not establish independent TEST accuracy or satisfy the model promotion gates.',
      ],
    }),
    events: [...clips.values()].flatMap((clip) => clip.events),
  };

  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    status: report.status,
    promotable: report.promotable,
    evidenceReady: report.evidenceReady,
    out: args.out,
    clips: clips.size,
    frames: frames.length,
    cameraHours: Number(report.metrics.coverage.cameraHours.toFixed(4)),
    events: report.events.length,
    blockers,
  }, null, 2));
  return report.evidenceReady ? 0 : 1;
}

process.exitCode = main();

/**
 * Replay a timestamped sequence of frames through the production decision core.
 *
 * The point is that nothing here reimplements anything. It drives the same
 * modules the live loop in app/page.tsx drives — `sampleFrameClock`,
 * `stabilizePostureDetections`, `describePeople/Phones/Knives`,
 * `updateIntrusionTracks`, `evaluateFrame` — in the same order, with the clip's
 * own timestamps as the clock. A benchmark that scored isolated images through a
 * separate code path would be measuring a program that is not deployed, which is
 * how the withdrawn knife benchmark came to report numbers nobody could act on.
 *
 * Detections come in from outside (the browser in a live session, or
 * training/offline_coco_adapter.py for a recorded clip), because running the ONNX
 * graph is the one part that genuinely differs between the two environments. That
 * boundary is covered by a cross-language fixture: see
 * tests/fixtures/coco-decode-parity.json.
 */

import type { Detection } from '../../app/vision.ts';
import { confirmAcrossScans, createScanConfirmationState, dropPhonesOnKnives } from '../../app/vision-base.ts';
import { judgeKnifeResult } from '../../app/knife-worker-policy.ts';
import {
  createFrameClock,
  sampleFrameClock,
  type FrameClockState,
  type FrameSample,
} from '../../app/frame-clock.ts';
import {
  createIntrusionTrackerState,
  updateIntrusionTracks,
  type IntrusionTrackerState,
  type NormalizedPoint,
} from '../../app/spatial-events.ts';
import {
  createDecisionState,
  DEFAULT_DECISION_OPTIONS,
  evaluateFrame,
  type BehaviorEvent,
  type DecisionOptions,
  type DecisionState,
  type FrameDecision,
} from '../ai/decision-engine.ts';
import { describeKnives, describePeople, describePhones } from '../ai/observation.ts';
import {
  createPostureStabilizerState,
  stabilizePostureDetections,
  type PostureStabilizerState,
} from '../ai/posture-stabilizer.ts';
import type { FrameQualityReason } from '../../app/behavior.ts';
import type { PosePostureVerdict } from '../ai/pose-posture.ts';
import type { HandPoint } from '../ai/hand-evidence.ts';

export type ReplayBox = Readonly<{ bbox: readonly [number, number, number, number]; score: number }>;
export type ReplayPerson = ReplayBox & Readonly<{
  posture: 'sitting' | 'standing' | 'unknown';
  /** Optional per-frame posture ground truth, for the confusion matrix. */
  truthPosture?: 'sitting' | 'standing' | 'unknown';
  /** Optional ground-truth identity, so ID switches can be counted against it
   * rather than guessed from geometry. */
  truthTrackId?: string;
  /** Optional pose verdict measured on this frame. Fused with `posture` by the
   * same lib/ai/posture-fusion.ts rule the live loop uses. */
  pose?: PosePostureVerdict;
  /** Fresh hand points measured on this frame; absent points use the same
   * geometry fallback as the dashboard. These are detections, not truth labels. */
  hands?: readonly (readonly HandPoint[])[] | null;
}>;

export type ReplayKnifeScan = Readonly<{
  frameId: number;
  captureTimeMs: number;
  generation: number;
}>;

export type ReplayFrame = Readonly<{
  sampleId: string;
  videoId: string;
  sessionId?: string;
  cameraId: string;
  /** Milliseconds into the clip. Doubles as the clock, which is what makes the
   * temporal rules reproducible: the same clip always replays identically. */
  timestampMs: number;
  frameWidth: number;
  frameHeight: number;
  people: readonly ReplayPerson[];
  phones: readonly ReplayBox[];
  knives: readonly ReplayBox[];
  /** Identity/timing of the worker result actually available on this frame.
   * Reusing an id is a reread, never an independent knife sighting. Null means
   * not assessed. Omission is a synchronous per-frame detector simulation. */
  knifeScan?: ReplayKnifeScan | null;
  cameraGeneration?: number;
  /** Frame quality, when the source recorded it. Defaults to usable. */
  quality?: Readonly<{ compromised: boolean; reason: FrameQualityReason }>;
  /** Conditions for per-condition metric breakdowns. */
  conditions?: Readonly<{ distance?: string; occlusion?: string; lighting?: string }>;
}>;

export type ReplayOptions = Readonly<{
  decision?: DecisionOptions;
  zone?: Readonly<{ enabled: boolean; polygon: readonly NormalizedPoint[] }>;
  modelVersion?: string;
  configVersion?: string;
  /** Tolerance before a gap in timestamps counts as the stream freezing. Defaults
   * to the live value; a clip sampled at 1 fps needs it raised deliberately. */
  staleAfterMs?: number;
  /** Input boxes should already be thresholded as the detector would emit them.
   * Supply this when capturing at a lower score floor than the locked threshold. */
  knifeThreshold?: number;
}>;

export type ReplayFrameResult = Readonly<{
  frame: ReplayFrame;
  sample: FrameSample;
  decision: FrameDecision;
  /** Track ids assigned to this frame's people, in input order. */
  trackIds: readonly number[];
  /** The stabilized posture the decision engine actually saw, in input order.
   * Reported separately from the raw per-frame posture because the temporal vote
   * is part of production, so that is what a confusion matrix must score. */
  stabilizedPostures: readonly ('sitting' | 'standing' | 'unknown')[];
}>;

export type ReplayTrackingStats = Readonly<{
  framesScored: number;
  framesSkipped: number;
  /** Distinct track ids the tracker created across the clip. */
  tracksCreated: number;
  /** Ground-truth identities that changed tracker id. Counted only where the
   * input supplied `truthTrackId`; reported as null otherwise rather than as 0,
   * because "no ground truth" is not "no switches". */
  idSwitches: number | null;
  /** Confirmed posture changing on one track between consecutive observations. */
  postureFlips: number;
  /** Posture flips where the ground truth did not change, i.e. pure instability.
   * Null when per-frame posture truth was not supplied. */
  unstablePostureFlips: number | null;
}>;

export type ReplayResult = Readonly<{
  frames: readonly ReplayFrameResult[];
  events: readonly BehaviorEvent[];
  tracking: ReplayTrackingStats;
  /** Wall-clock span of the clip, used for per-camera-hour rates. */
  durationMs: number;
  /** Every frame recorded the worker result or explicitly recorded its absence. */
  knifeScanTimingRecorded: boolean;
  /** At least one recorded scan passed freshness and generation checks. */
  knifeScanTimingMeasured: boolean;
}>;

const DEFAULT_QUALITY = { compromised: false, reason: 'ok' as FrameQualityReason };

/** Replay one continuous clip. Frames are sorted by timestamp because temporal
 * rules are only meaningful in order, and a manifest is not guaranteed to be. */
export function replayClip(frames: readonly ReplayFrame[], options: ReplayOptions = {}): ReplayResult {
  const ordered = [...frames].sort((left, right) => left.timestampMs - right.timestampMs);
  let clock: FrameClockState = createFrameClock();
  let stabilizer: PostureStabilizerState = createPostureStabilizerState();
  let intrusion: IntrusionTrackerState = createIntrusionTrackerState();
  let decision: DecisionState = createDecisionState();
  let knifeConfirmation = createScanConfirmationState();
  let cameraGeneration: number | undefined;
  if (options.knifeThreshold !== undefined
      && (!Number.isFinite(options.knifeThreshold) || options.knifeThreshold <= 0 || options.knifeThreshold >= 1)) {
    throw new RangeError('knifeThreshold must be finite and strictly between 0 and 1');
  }

  const results: ReplayFrameResult[] = [];
  const events: BehaviorEvent[] = [];
  const seenTrackIds = new Set<number>();
  const truthToTrack = new Map<string, number>();
  const confirmedPosture = new Map<number, { posture: string; truth?: string }>();
  let idSwitches = 0;
  let hasTruthIdentities = false;
  let postureFlips = 0;
  let unstablePostureFlips = 0;
  let hasTruthPostures = false;
  let framesSkipped = 0;
  let hasAcceptedRecordedScan = false;

  for (const frame of ordered) {
    const recordedScan = frame.knifeScan;
    if ((frame.cameraGeneration !== undefined && (!Number.isSafeInteger(frame.cameraGeneration) || frame.cameraGeneration < 0))
        || (recordedScan && (!Number.isSafeInteger(recordedScan.frameId) || recordedScan.frameId < 0
          || !Number.isSafeInteger(recordedScan.generation) || recordedScan.generation < 0
          || !Number.isFinite(recordedScan.captureTimeMs)))) {
      throw new RangeError('Recorded knife scan requires integer identity/generation and finite capture time');
    }
    const clocked = sampleFrameClock(clock, {
      readyState: 4,
      mediaTime: frame.timestampMs / 1000,
      now: frame.timestampMs,
    }, options.staleAfterMs);
    clock = clocked.state;
    const generation = frame.cameraGeneration ?? 0;
    if (cameraGeneration !== undefined && generation !== cameraGeneration) {
      knifeConfirmation = createScanConfirmationState();
      decision = createDecisionState();
      stabilizer = createPostureStabilizerState();
      intrusion = createIntrusionTrackerState();
    } else if (clocked.sample.discontinuity) {
      // As in resetTemporalTrackers(): an already consumed pre-freeze scan
      // cannot count again as the first sighting of the resumed timeline.
      knifeConfirmation = { ...createScanConfirmationState(), frameId: knifeConfirmation.frameId };
    }
    cameraGeneration = generation;

    if (clocked.sample.status !== 'fresh') {
      framesSkipped += 1;
      const paused = evaluateFrame(decision, {
        cameraId: frame.cameraId,
        frame: clocked.sample,
        quality: frame.quality ?? DEFAULT_QUALITY,
        people: [], phones: [], knives: [],
        intrusionTrackIds: [], intrusionEntries: [],
        zoneEnabled: Boolean(options.zone?.enabled),
        modelVersion: options.modelVersion ?? 'unknown',
        configVersion: options.configVersion ?? 'unknown',
      }, options.decision ?? DEFAULT_DECISION_OPTIONS);
      decision = paused.state;
      results.push({
        frame, sample: clocked.sample, decision: paused.decision, trackIds: [], stabilizedPostures: [],
      });
      continue;
    }

    const peopleDetections: Detection[] = frame.people.map((person) => ({
      x1: person.bbox[0], y1: person.bbox[1], x2: person.bbox[2], y2: person.bbox[3],
      score: person.score,
      classId: person.posture === 'standing' ? 1 : 0,
      label: person.posture === 'standing' ? 'Đứng' : person.posture === 'sitting' ? 'Ngồi' : 'Chưa rõ tư thế',
      group: 'posture',
      posture: person.posture,
    }));
    const stabilized = stabilizePostureDetections(stabilizer, peopleDetections, frame.timestampMs,
      (_trackId, index) => {
        const pose = frame.people[index]?.pose;
        return pose ? { verdict: pose, observedAt: frame.timestampMs } : null;
      });
    stabilizer = stabilized.state;
    const people = stabilized.people;
    const trackIds = people.map((person) => person.trackId as number);
    for (const trackId of trackIds) seenTrackIds.add(trackId);

    // ID switches against ground truth, where the clip provides it.
    frame.people.forEach((person, index) => {
      if (person.truthTrackId === undefined) return;
      hasTruthIdentities = true;
      const assigned = trackIds[index];
      const previous = truthToTrack.get(person.truthTrackId);
      if (previous !== undefined && previous !== assigned) idSwitches += 1;
      truthToTrack.set(person.truthTrackId, assigned);
    });

    // Posture flips: the confirmed label changing on one track.
    people.forEach((person, index) => {
      const trackId = person.trackId as number;
      const current = person.posture ?? 'unknown';
      const truth = frame.people[index]?.truthPosture;
      if (truth !== undefined) hasTruthPostures = true;
      const last = confirmedPosture.get(trackId);
      if (last && last.posture !== current) {
        postureFlips += 1;
        if (truth !== undefined && last.truth === truth) unstablePostureFlips += 1;
      }
      confirmedPosture.set(trackId, { posture: current, truth });
    });

    const phones: Detection[] = frame.phones.map((phone) => ({
      x1: phone.bbox[0], y1: phone.bbox[1], x2: phone.bbox[2], y2: phone.bbox[3],
      score: phone.score, classId: 67, label: 'cell phone', group: 'phone',
    }));
    const knifeCandidates: Detection[] = frame.knives
      .filter((knife) => knife.score >= (options.knifeThreshold ?? 0))
      .map((knife) => ({
      x1: knife.bbox[0], y1: knife.bbox[1], x2: knife.bbox[2], y2: knife.bbox[3],
      score: knife.score, classId: 0, label: 'Dao', group: 'knife',
    }));
    const scan = frame.knifeScan === undefined
      ? { frameId: clocked.sample.frameId, captureTimeMs: frame.timestampMs, generation }
      : frame.knifeScan;
    const acceptedScan = scan && judgeKnifeResult({
      resultGeneration: scan.generation, currentGeneration: generation,
      resultCaptureTimeMs: scan.captureTimeMs, nowMs: frame.timestampMs,
    }) === 'accept';
    if (recordedScan && acceptedScan) hasAcceptedRecordedScan = true;
    if (frame.quality?.compromised) {
      knifeConfirmation = { ...createScanConfirmationState(), frameId: knifeConfirmation.frameId };
    } else {
      knifeConfirmation = confirmAcrossScans(knifeConfirmation,
        acceptedScan ? { frameId: scan.frameId, detections: knifeCandidates } : null, 0.22);
    }
    const knives = knifeConfirmation.confirmed;
    const phonesSeen = dropPhonesOnKnives(phones, knives);
    const handsFor = (trackId: number) => frame.people[trackIds.indexOf(trackId)]?.hands ?? null;

    let intrusionTrackIds: readonly number[] = [];
    let intrusionEntries: readonly number[] = [];
    if (options.zone?.enabled) {
      const update = updateIntrusionTracks(
        intrusion, people, options.zone.polygon, frame.frameWidth, frame.frameHeight, frame.timestampMs,
      );
      intrusion = update.state;
      intrusionTrackIds = update.activeTrackIds;
      intrusionEntries = update.events.map((event) => event.trackId);
    }

    const evaluated = evaluateFrame(decision, {
      cameraId: frame.cameraId,
      frame: clocked.sample,
      quality: frame.quality ?? DEFAULT_QUALITY,
      people: describePeople(people, stabilizer),
      phones: describePhones(phonesSeen, people, handsFor),
      knives: describeKnives(knives, people, handsFor),
      intrusionTrackIds,
      intrusionEntries,
      zoneEnabled: Boolean(options.zone?.enabled),
      modelVersion: options.modelVersion ?? 'unknown',
      configVersion: options.configVersion ?? 'unknown',
    }, options.decision ?? DEFAULT_DECISION_OPTIONS);
    decision = evaluated.state;
    events.push(...evaluated.decision.events);
    results.push({
      frame,
      sample: clocked.sample,
      decision: evaluated.decision,
      trackIds,
      stabilizedPostures: people.map((person) => person.posture ?? 'unknown'),
    });
  }

  const first = ordered[0]?.timestampMs ?? 0;
  const last = ordered[ordered.length - 1]?.timestampMs ?? 0;
  const knifeScanTimingRecorded = ordered.length > 0 && ordered.every((frame) => frame.knifeScan !== undefined);
  return {
    frames: results,
    events,
    durationMs: Math.max(0, last - first),
    knifeScanTimingRecorded,
    knifeScanTimingMeasured: knifeScanTimingRecorded && hasAcceptedRecordedScan,
    tracking: {
      framesScored: results.length - framesSkipped,
      framesSkipped,
      tracksCreated: seenTrackIds.size,
      idSwitches: hasTruthIdentities ? idSwitches : null,
      postureFlips,
      unstablePostureFlips: hasTruthPostures ? unstablePostureFlips : null,
    },
  };
}

/** Replay a manifest spanning several clips. Each video is its own continuous
 * timeline, so state must not carry across them: sharing a tracker between two
 * recordings would invent identities that span a cut. */
export function replayManifest(
  frames: readonly ReplayFrame[],
  options: ReplayOptions = {},
): { clips: Map<string, ReplayResult>; totalDurationMs: number } {
  const byVideo = new Map<string, ReplayFrame[]>();
  for (const frame of frames) {
    const existing = byVideo.get(frame.videoId) ?? [];
    existing.push(frame);
    byVideo.set(frame.videoId, existing);
  }
  const clips = new Map<string, ReplayResult>();
  let totalDurationMs = 0;
  for (const [videoId, clipFrames] of [...byVideo].sort(([left], [right]) => left.localeCompare(right))) {
    const result = replayClip(clipFrames, options);
    clips.set(videoId, result);
    totalDurationMs += result.durationMs;
  }
  return { clips, totalDurationMs };
}

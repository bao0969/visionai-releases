'use client';

/**
 * The active-learning side channel.
 *
 * Side channel is the whole design constraint. Production detection ran before
 * any of this and does not read its result: nothing here can change a threshold,
 * a decision, an alert or a notification, and every entry point either is pure
 * or cannot throw. If the store is down, the network is down, the canvas is
 * tainted or this module has a bug, the camera keeps detecting and the operator
 * keeps getting alerts — the only thing lost is a dataset sample.
 *
 * It is also cheap. `collectFromFrame` is arithmetic over the few dozen boxes
 * the frame already produced; it does not encode an image, cut a clip, or touch
 * the network. Evidence is captured by the caller, lazily, and only for the
 * requests this returns — which after the cooldown in
 * lib/ai-review/collection-policy.ts is almost always none.
 */

import type { Detection } from './vision-base.ts';
import type { FrameQualityReason } from './behavior.ts';
import type { CandidateReason, CandidateSource } from '../lib/ai-review/candidate.ts';
import {
  applyCollectionPolicy,
  createPolicyState,
  storageDedupKey,
  type DedupIdentity,
  type PolicyOptions,
  type PolicyState,
} from '../lib/ai-review/collection-policy.ts';
import { selectSample, type SelectorSignals } from '../lib/ai-review/sample-selector.ts';

export type ActiveLearningState = Readonly<{ policy: PolicyState }>;

export function createActiveLearningState(): ActiveLearningState {
  return { policy: createPolicyState() };
}

/** One thing the production pipeline predicted this frame, in the terms the
 * selector grades. Built by `describeObjectPredictions` below, or by the caller
 * for a behaviour event. */
export type FramePrediction = SelectorSignals & Readonly<{
  model: string;
  trackId: number | null;
  /** Stable identity when there is no track, so the cooldown has something to
   * key on other than the whole scene. */
  evidenceKey?: string;
}>;

function area(box: Detection) {
  return Math.max(0, box.x2 - box.x1) * Math.max(0, box.y2 - box.y1);
}

function intersection(a: Detection, b: Detection) {
  const width = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
  const height = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * Describe the objects in this frame as gradeable predictions.
 *
 * Three derived numbers, each measured rather than assumed:
 *
 *  - `objectAreaRatio` — the box against the frame. The knife model's benchmark
 *    contains zero small or distant instances, so a small box is precisely the
 *    case no measurement in this repository covers.
 *  - `occlusionRatio` — how much of this box another *candidate* box covers.
 *    Person boxes are excluded; see the comment on `peers` below for what
 *    including them did.
 *  - `modelLabels` — the labels of candidate detections overlapping this one
 *    heavily. More than one distinct label there is two models claiming the same
 *    pixels, which is the disagreement the selector is looking for.
 *
 * Operator rejections arrive already summarised, from `summarizeRejections` in
 * lib/ai-review/feedback-signals.ts, and are keyed by detection group.
 *
 * `transient` and an abnormal `posture` are deliberately not supplied. Nothing
 * in this repository measures either — there is no temporal object tracker for
 * unlabelled objects, and no abnormal-posture model is loaded (see
 * PROJECT_STATUS.md on Fall V2). The selector still supports both reasons for
 * the callers that do have those signals; this one does not invent them.
 */
export function describeObjectPredictions(input: Readonly<{
  detections: readonly Detection[];
  /** Only these groups become candidates. People are excluded: they are the
   * most numerous class by far and the least informative per sample. */
  groups: readonly Detection['group'][];
  thresholds: Readonly<Partial<Record<Detection['group'], number>>>;
  frameWidth: number;
  frameHeight: number;
  frameQuality: FrameQualityReason;
  /** Operator rejections on this camera, from
   * `summarizeRejections` in lib/ai-review/feedback-signals.ts. Keyed by
   * detection group rather than by label: an alert is labelled with a behaviour
   * sentence and a detection with a class name ("Dao", "cell phone"), and the
   * group is the coarsest join between them that is actually true. */
  recentFalseAlarms?: ReadonlyMap<string, number>;
  /** Groups an operator rejected recently enough that the frames arriving now
   * are plausibly the same mistake. */
  sameIncident?: ReadonlySet<string>;
  /** Heavy overlap at or above which two boxes are claiming the same object. */
  overlapForDisagreement?: number;
}>): FramePrediction[] {
  const frameArea = Math.max(1, input.frameWidth * input.frameHeight);
  const overlapThreshold = input.overlapForDisagreement ?? 0.6;
  const candidates = input.detections.filter((detection) => input.groups.includes(detection.group));

  return candidates.map((detection) => {
    const own = area(detection);
    // Peers only — other *object* claims, never the person boxes that share the
    // frame.
    //
    // Comparing against every detection was wrong in both directions at once. A
    // person's box contains the knife they are holding, so `intersection /
    // knifeArea` is 1.0, and every held knife came back as `model_disagreement`
    // ("person" read as a rival claim about those pixels) *and* as
    // `occluded_object` (containment read as occlusion). Held objects are the
    // main thing this collector is pointed at, so those two reasons fired on
    // almost every sample and meant nothing — the failure mode the reason list
    // was written to avoid.
    //
    // A person box is context. It is not a second model claiming the object, and
    // with axis-aligned boxes and no depth it is not evidence of occlusion
    // either.
    const peers = candidates.filter((other) => other !== detection);
    const overlapping = peers.filter((other) => own > 0 && intersection(detection, other) / own >= overlapThreshold);
    const occlusion = own > 0
      ? Math.min(1, Math.max(0, ...peers.map((other) => intersection(detection, other) / own), 0))
      : 0;
    const labels = [detection.label, ...overlapping.map((other) => other.label)];

    return {
      model: detection.group,
      label: detection.label,
      confidence: detection.score,
      threshold: input.thresholds[detection.group] ?? 0,
      trackId: detection.trackId ?? null,
      // Group and label only — deliberately no position.
      //
      // Only posture detections carry a track id (see `trackId` in
      // app/vision-base.ts), so every phone and knife falls back to this key. A
      // key containing the box position therefore changed on every frame as the
      // object moved, which made a moving object a brand-new subject each frame:
      // the cooldown and the per-key cap never applied, and one untracked knife
      // drifting across the frame produced samples until the *global* cap
      // stopped it — measured at 40 over thirty seconds, against an intended 4.
      //
      // Two knives on one camera now share a key, which under-samples the rarer
      // of them. That is the right way to be wrong here: over-merging costs a
      // few samples, under-merging costs the cap entirely. When an object
      // tracker exists, key on the track instead and this goes away.
      evidenceKey: `${detection.group}:${detection.label}`,
      objectAreaRatio: own / frameArea,
      occlusionRatio: occlusion,
      frameQuality: input.frameQuality,
      ...(labels.length > 1 ? { modelLabels: labels } : {}),
      ...(input.recentFalseAlarms?.has(detection.group)
        ? { recentFalseAlarms: input.recentFalseAlarms.get(detection.group) }
        : {}),
      ...(input.sameIncident?.has(detection.group) ? { operatorFalseAlarm: true } : {}),
    } satisfies FramePrediction;
  });
}

/** Everything the store needs except the evidence and the id, both of which the
 * caller supplies only once it knows a request exists. */
export type CandidateRequest = Readonly<{
  dedupKey: string;
  source: Readonly<{ cameraId: string; sourceType: CandidateSource['sourceType']; capturedAt: string }>;
  prediction: Readonly<{ model: string; modelVersion: string; label: string; confidence: number; threshold: number }>;
  hardExampleReasons: readonly CandidateReason[];
  priority: number;
  environment: Readonly<{
    frameWidth: number;
    frameHeight: number;
    cameraQuality?: string;
    posture?: 'normal' | 'abnormal' | 'unknown';
    trackId: number | null;
  }>;
}>;

export type FrameCollectionInput = Readonly<{
  cameraId: string;
  sourceType: CandidateSource['sourceType'];
  /** Monotonic milliseconds — the frame's own capture time, so the cooldown is
   * measured on the same clock as the decision it throttles. */
  capturedAtMs: number;
  /** Wall-clock ISO for the stored row. Kept separate because a monotonic clock
   * is not a date and a date is not monotonic. */
  capturedAt: string;
  modelVersion: string;
  frameWidth: number;
  frameHeight: number;
  frameQuality: FrameQualityReason;
  predictions: readonly FramePrediction[];
}>;

/**
 * Grade every prediction in the frame and return the few worth storing.
 *
 * Pure: state in, state out, no clock, no network, no canvas. The caller threads
 * the returned state into the next frame exactly as the decision engine's state
 * is threaded, which is what makes a thirty-second incident testable in a
 * millisecond.
 */
export function collectFromFrame(
  state: ActiveLearningState,
  input: FrameCollectionInput,
  options: Partial<PolicyOptions> = {},
): { state: ActiveLearningState; requests: CandidateRequest[] } {
  let policy = state.policy;
  const requests: CandidateRequest[] = [];

  for (const prediction of input.predictions) {
    const verdict = selectSample(prediction);
    if (!verdict.shouldCollect) continue;

    const identity: DedupIdentity = {
      cameraId: input.cameraId,
      model: prediction.model,
      label: prediction.label,
      trackId: prediction.trackId,
      ...(prediction.evidenceKey ? { evidenceKey: prediction.evidenceKey } : {}),
    };
    const applied = applyCollectionPolicy(policy, {
      identity,
      reasons: verdict.reasons,
      confidence: prediction.confidence,
      now: input.capturedAtMs,
    }, options);
    policy = applied.state;
    if (!applied.decision.collect) continue;

    requests.push({
      // Derived, not random: two tabs watching the same camera produce the same
      // key for the same moment, and the store's unique index makes the second
      // write a no-op instead of a duplicate row.
      dedupKey: storageDedupKey(identity, input.capturedAtMs, options.cooldownMs),
      source: { cameraId: input.cameraId, sourceType: input.sourceType, capturedAt: input.capturedAt },
      prediction: {
        model: prediction.model,
        modelVersion: input.modelVersion,
        label: prediction.label,
        confidence: prediction.confidence,
        threshold: prediction.threshold,
      },
      hardExampleReasons: verdict.reasons,
      priority: verdict.priority,
      environment: {
        frameWidth: input.frameWidth,
        frameHeight: input.frameHeight,
        ...(input.frameQuality !== 'ok' ? { cameraQuality: input.frameQuality } : {}),
        ...(prediction.posture ? { posture: prediction.posture } : {}),
        trackId: prediction.trackId,
      },
    });
  }

  return { state: { policy }, requests };
}

export type SubmitOptions = Readonly<{
  /** Called at most once per batch, and only when there is something to store.
   * This is where the JPEG encode happens, so it must not happen before here. */
  captureThumbnail?: () => string | undefined;
  clip?: Readonly<{ id: string; startMs: number; endMs: number }>;
  fetchImpl?: typeof fetch;
  newId?: () => string;
}>;

/**
 * Send a batch of candidates to the store.
 *
 * Every failure is swallowed and counted. There is no rethrow, no `setError`,
 * no retry queue: a dataset sample is not worth one frame of monitoring, and an
 * exception escaping into the inference loop would cost exactly that. The return
 * value says how many were stored, which is enough for a status line and for a
 * test to assert on.
 */
export async function submitCandidates(
  requests: readonly CandidateRequest[],
  options: SubmitOptions = {},
): Promise<{ stored: number; failed: number }> {
  if (!requests.length) return { stored: 0, failed: 0 };
  const send = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!send) return { stored: 0, failed: requests.length };

  let thumbnail: string | undefined;
  try {
    // Encoding is the expensive part and it happens here, once, for a batch we
    // already know is non-empty — never per frame and never per prediction.
    thumbnail = options.captureThumbnail?.();
  } catch {
    // A tainted canvas throws on toDataURL. Losing the image must not lose the
    // sample: the reasons and the provenance are still worth having.
    thumbnail = undefined;
  }

  let stored = 0;
  let failed = 0;
  for (const request of requests) {
    try {
      const response = await send('/api/ai-review/candidates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          id: (options.newId ?? defaultId)(),
          ...request,
          evidence: {
            ...(thumbnail ? { thumbnail } : {}),
            ...(options.clip
              ? { clipId: options.clip.id, clipStartMs: options.clip.startMs, clipEndMs: options.clip.endMs }
              : {}),
          },
        }),
      });
      if (response.ok) stored += 1; else failed += 1;
    } catch {
      failed += 1;
    }
  }
  return { stored, failed };
}

function defaultId() {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `candidate_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

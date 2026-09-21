/**
 * Turn what the operator rejected into a signal the selector can use.
 *
 * This closes the loop the rest of the pipeline was built for. An operator
 * pressing "sai" on a knife alert is the single most informative thing that
 * happens in this system: it says the production model is wrong *right now, on
 * this camera, in this lighting*. Until this module existed that verdict went
 * into the alert history and stopped there, so `user_false_alarm` and
 * `repeated_false_positive` were reasons the selector supported and nothing
 * could ever trigger.
 *
 * The join is the awkward part and is worth stating plainly. Alerts are labelled
 * with behaviour sentences — "Nguy hiểm: người #3 đang cầm dao" — while
 * candidates are labelled with detection classes ("Dao", "cell phone"). The two
 * vocabularies never meet, so a rejection is mapped to the *detection group*
 * whose output produced the behaviour, which is the coarsest join that is
 * actually true. `knife_holder` informs knife detections; `sitting_phone`
 * informs phone detections. `intrusion` and `crowd` are person-count rules and
 * this collector does not sample people, so they map to nothing rather than
 * being forced onto some group.
 *
 * Nothing here is ground truth. A rejected alert says the alert was wrong, not
 * what was in the frame — `app/alert-feedback.ts` already makes that point, and
 * this module only decides what to *look at* more closely.
 */

import type { BehaviorKind } from '../ai/decision-engine.ts';

/** Detection groups this collector samples. Deliberately narrow: a rejection
 * can only inform a group whose detections become candidates. */
export type FeedbackGroup = 'knife' | 'phone';

/**
 * Which detection group a rejected behaviour informs.
 *
 * Returns null for behaviours built on person counts or frame statistics rather
 * than on an object detection. Mapping those onto some group anyway would
 * attribute a crowd complaint to the knife model.
 */
export function detectionGroupForBehavior(behavior: string | null | undefined): FeedbackGroup | null {
  switch (behavior) {
    case 'knife_holder': return 'knife';
    case 'sitting_phone': return 'phone';
    // 'intrusion' and 'crowd' are rules over person detections; 'camera_quality'
    // is a frame statistic. None of them is evidence about an object model.
    case 'intrusion':
    case 'crowd':
    case 'camera_quality':
      return null;
    default: return null;
  }
}

/**
 * Recover the behaviour from a stored alert label.
 *
 * Needed because `AlertRecord.evidence` is only present on records this session
 * created: the server stores the operator-facing fields and not the behaviour
 * key (see app/alert-record.ts). Without this, restarting the dashboard would
 * throw away every rejection an operator had already made, which is exactly the
 * history worth keeping.
 *
 * Matched on the distinctive phrase rather than the whole sentence, because the
 * labels interpolate a track id and a count. The pairing is verified against the
 * real `evaluateFrame` output in the tests rather than against a copy of the
 * templates here, so a label reworded in the decision engine fails the test
 * instead of silently returning null for ever.
 */
export function behaviorFromAlertLabel(label: string): BehaviorKind | null {
  const text = label.toLowerCase();
  if (text.includes('cầm dao')) return 'knife_holder';
  if (text.includes('cầm điện thoại')) return 'sitting_phone';
  if (text.includes('xâm nhập')) return 'intrusion';
  if (text.includes('đông người')) return 'crowd';
  if (text.includes('camera bị che')) return 'camera_quality';
  return null;
}

export type OperatorRejection = Readonly<{
  cameraId: string;
  /** The behaviour key when the record still carries it. Preferred over the
   * label, which is a rendering of it. */
  behavior?: string | null;
  label: string;
  /** Epoch milliseconds. The alert's own time, not when it was reviewed: what
   * matters is when the mistake happened. */
  occurredAtMs: number;
}>;

export type FeedbackWindowOptions = Readonly<{
  /** How far back a rejection still counts toward a pattern. */
  patternWindowMs: number;
  /** How recently a rejection must have happened for the frames arriving now to
   * be treated as part of the same mistake. */
  sameIncidentWindowMs: number;
}>;

export const DEFAULT_FEEDBACK_WINDOWS: FeedbackWindowOptions = Object.freeze({
  // A shift. Long enough that "this camera keeps crying wolf about knives" is
  // visible, short enough that last week's lighting is not counted as today's.
  patternWindowMs: 6 * 60 * 60 * 1_000,
  // The frames right after an operator says "that was wrong" are the most
  // valuable ones in the whole pipeline, and two minutes is generous for the
  // scene to still be the scene they rejected.
  sameIncidentWindowMs: 2 * 60 * 1_000,
});

export type FeedbackSignals = Readonly<{
  /** Group → how many rejections of it this camera has had inside the window. */
  recentFalseAlarms: ReadonlyMap<FeedbackGroup, number>;
  /** Groups rejected recently enough that arriving frames are plausibly the
   * same mistake. */
  sameIncident: ReadonlySet<FeedbackGroup>;
}>;

const EMPTY: FeedbackSignals = Object.freeze({
  recentFalseAlarms: new Map<FeedbackGroup, number>(),
  sameIncident: new Set<FeedbackGroup>(),
});

/**
 * Summarise one camera's rejections.
 *
 * Scoped to a camera on purpose. A knife false positive in a dim stairwell says
 * nothing about a well-lit lobby, and pooling cameras would let one bad install
 * flood every other camera's queue.
 *
 * Pure and clock-free: `now` is passed in, so the windows are testable without
 * waiting for them.
 */
export function summarizeRejections(
  rejections: readonly OperatorRejection[],
  cameraId: string,
  now: number,
  options: Partial<FeedbackWindowOptions> = {},
): FeedbackSignals {
  if (!rejections.length) return EMPTY;
  const settings = { ...DEFAULT_FEEDBACK_WINDOWS, ...options };
  const camera = cameraId.trim().toLowerCase();
  const counts = new Map<FeedbackGroup, number>();
  const sameIncident = new Set<FeedbackGroup>();

  for (const rejection of rejections) {
    if (rejection.cameraId.trim().toLowerCase() !== camera) continue;
    if (!Number.isFinite(rejection.occurredAtMs)) continue;
    const age = now - rejection.occurredAtMs;
    // A rejection stamped in the future is a clock problem, not a signal.
    if (age < 0 || age > settings.patternWindowMs) continue;

    const behavior = rejection.behavior ?? behaviorFromAlertLabel(rejection.label);
    const group = detectionGroupForBehavior(behavior);
    if (!group) continue;

    counts.set(group, (counts.get(group) ?? 0) + 1);
    if (age <= settings.sameIncidentWindowMs) sameIncident.add(group);
  }
  return { recentFalseAlarms: counts, sameIncident };
}

/** The shape this module needs from an alert record, and nothing more, so it
 * does not depend on the dashboard's type. */
export type ReviewedAlert = Readonly<{
  label: string;
  cameraId?: string;
  occurredAt?: string;
  evidence?: Readonly<{ behavior?: string }>;
  feedback?: Readonly<{ verdict: string }>;
}>;

/**
 * Pick the rejections out of an alert history.
 *
 * Only `wrong` counts. `unsure` is explicitly not a rejection — an operator who
 * could not tell has not told us the model was mistaken, and counting it would
 * make "I don't know" a vote against the model.
 */
export function rejectionsFromAlerts(alerts: readonly ReviewedAlert[]): OperatorRejection[] {
  const rejections: OperatorRejection[] = [];
  for (const alert of alerts) {
    if (alert.feedback?.verdict !== 'wrong') continue;
    const occurredAtMs = Date.parse(alert.occurredAt ?? '');
    if (!Number.isFinite(occurredAtMs)) continue;
    rejections.push({
      cameraId: alert.cameraId || 'default',
      behavior: alert.evidence?.behavior ?? null,
      label: alert.label,
      occurredAtMs,
    });
  }
  return rejections;
}

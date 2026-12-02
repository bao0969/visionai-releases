/**
 * Turns one frame's detections into confirmed behaviour events.
 *
 * This used to be ~200 lines inside `app/page.tsx`'s inference loop, which had
 * three consequences worth naming:
 *
 *  1. Nothing could be replayed. A recorded clip could not be scored through the
 *     same code that alerts live, so every "benchmark" measured a reimplementation
 *     instead of production.
 *  2. Behaviours were not independent. The phone timer was only updated inside
 *     the `phoneUse.sitting` branch of an else-if chain, so an active intrusion or
 *     a knife candidate meant the phone timer was neither advanced nor reset — it
 *     just froze, and resumed later as if no time had passed. Display priority and
 *     evaluation were the same mechanism.
 *  3. Alert de-duplication was keyed on a single scene-wide string
 *     (`activeIncident`), so two people both sitting with phones produced one
 *     event, and whichever behaviour wrote the string last cleared the other's
 *     cooldown.
 *
 * Here every behaviour is evaluated every frame from the same immutable
 * observation, de-duplication is keyed per camera + behaviour + track + evidence,
 * and priority only decides which headline the operator reads.
 */

import type { FrameQualityReason } from '../../app/behavior.ts';
import {
  createHoldTrackerState,
  updateHoldTracker,
  type HoldObservation,
  type HoldTrackerState,
} from './track-hold-tracker.ts';

export type BehaviorKind = 'camera_quality' | 'knife_holder' | 'intrusion' | 'sitting_phone' | 'crowd';

export type AlertLevel = 'warning' | 'danger';

/** How sure the system is that a *person* is present and where. Deliberately
 * named so it cannot be passed off as a posture or behaviour confidence. */
export type PersonObservation = Readonly<{
  trackId: number;
  detectionScore: number;
  posture: 'sitting' | 'standing' | 'unknown';
  /** Share of the track's recent window agreeing with `posture`, in [0,1].
   * See `postureAgreement` in lib/ai/posture-stabilizer.ts. */
  postureAgreement: number;
  /** Desk-webcam mode: posture is unknown, and the operator configured the
   * camera as a desk webcam facing a seated person. An assumption, not evidence;
   * an alert that relies on it says so. */
  deskAssumedSitting?: boolean;
  /** Name of the enrolled person this track was recognised as (face, carried-on
   * face, or a confirmed body match; lib/ai/person-identity.ts isRecognised).
   * Recognised people are not counted towards a crowd. */
  knownName?: string;
}>;

/** Graded claims, kept apart on purpose. Bbox overlap is enough to say an object
 * is near a person; it is not enough to say that person is holding it. */
export type ObjectAssociation =
  /** Detected, no person close enough to associate with. */
  | 'visible_only'
  /** Inside/adjacent to a person's box, owner not resolved to a track. */
  | 'near_person'
  /** Associated with one tracked person's hand/upper-body region. */
  | 'held_candidate';

export type PhoneObservation = Readonly<{
  score: number;
  association: ObjectAssociation;
  ownerTrackId: number | null;
}>;

export type ObjectBox = Readonly<{ x1: number; y1: number; x2: number; y2: number }>;

export type KnifeObservation = Readonly<{
  score: number;
  association: ObjectAssociation;
  ownerTrackId: number | null;
  /** Identity for the object when it is first seen, so a new knife cannot
   * inherit an older one's confirmation timer. */
  evidenceKey: string;
  /** Where the knife is in frame pixels. When present, continuity is judged
   * from position rather than by comparing `evidenceKey` strings: a quantised
   * box changes whenever a held knife moves a few pixels across a grid line,
   * which restarted the confirmation and opened a fresh incident each time. */
  box?: ObjectBox;
}>;

export type FrameObservation = Readonly<{
  cameraId: string;
  /** From app/frame-clock.ts. Only `fresh` frames may move any timer. */
  frame: Readonly<{
    status: 'fresh' | 'repeat' | 'stale' | 'unusable';
    frameId: number;
    mediaTime: number;
    captureTime: number;
    frozenForMs: number;
    discontinuity: boolean;
  }>;
  quality: Readonly<{ compromised: boolean; reason: FrameQualityReason }>;
  people: readonly PersonObservation[];
  phones: readonly PhoneObservation[];
  knives: readonly KnifeObservation[];
  /** Track ids currently confirmed inside the zone (app/spatial-events.ts). */
  intrusionTrackIds: readonly number[];
  /** Track ids whose intrusion was newly confirmed on this frame. */
  intrusionEntries: readonly number[];
  zoneEnabled: boolean;
  modelVersion: string;
  configVersion: string;
}>;

export type DecisionOptions = Readonly<{
  phoneConfirmMs: number;
  knifeConfirmMs: number;
  crowdPersonThreshold: number;
  crowdConfirmMs: number;
  cameraQualityConfirmMs: number;
  incidentReminderMs: number;
  incidentClearMs: number;
  unknownGraceMs?: number;
  /** How long a knife run survives scans that did not see the knife. Defaults to
   * DEFAULT_KNIFE_MISS_GRACE_MS. */
  knifeMissGraceMs?: number;
}>;

/** The knife detector answers about once every 700-800ms. Treating one missed
 * scan as proof the knife was put down restarted the run so often that a knife
 * held for several seconds could stay unconfirmed. The bridged time is never
 * credited as hold time, so grace cannot confirm a run that was never seen for
 * knifeConfirmMs; it only keeps an existing run alive.
 *
 * Raised from 1000 to 2500 ms (2026-10-16): on the owner's UGREEN 4K webcam the
 * S3 model's misses on a held knife come in clusters (two or three scans: blade
 * turned or washed out by the window behind), so one scan of grace let the
 * alert flip on and off. This is a stability trial based on one selected
 * recording, not a measured improvement in detector recall. On fresh frame
 * updates, the existing 2500 ms track-forget limit also caps retention since
 * the last positive observation. The alert can therefore outlast a put-down
 * knife by up to 2.5 s before the next frame evaluation. Longer gaps (a 4 s run
 * of misses with the blade flat against the backlight) are not bridged. */
export const DEFAULT_KNIFE_MISS_GRACE_MS = 2_500;

export const DEFAULT_DECISION_OPTIONS: DecisionOptions = Object.freeze({
  phoneConfirmMs: 1_500,
  // Knife needs more confirmation than most classes: the standalone model was
  // only benchmarked on stock photography, never on camera footage.
  knifeConfirmMs: 1_200,
  crowdPersonThreshold: 4,
  crowdConfirmMs: 4_000,
  cameraQualityConfirmMs: 2_500,
  incidentReminderMs: 60_000,
  incidentClearMs: 2_000,
});

/** What the confidence number on an event actually measures. There is no
 * unlabelled confidence, and no zero standing in for "we did not record one". */
export type ConfidenceBasis =
  | 'phone_detection_score'
  | 'knife_detection_score'
  | 'person_detection_score'
  | 'min_person_detection_score'
  | 'not_a_model_score';

export type BehaviorEvent = Readonly<{
  behavior: BehaviorKind;
  cameraId: string;
  /** Null for scene-level behaviours (crowd, camera quality). */
  trackId: number | null;
  level: AlertLevel;
  label: string;
  /** Null when the behaviour is not derived from a model score at all. */
  confidence: number | null;
  confidenceBasis: ConfidenceBasis;
  /** Why this fired, in terms a reviewer can check against the evidence frame. */
  reason: string;
  frameId: number;
  mediaTime: number;
  captureTime: number;
  modelVersion: string;
  configVersion: string;
  incidentKey: string;
  /** True when this is a reminder for an incident that is already open. */
  reminder: boolean;
}>;

export type BehaviorStatus = Readonly<{
  /** Per-behaviour confirmation, independent of which one wins the headline. */
  confirmed: boolean;
  pending: boolean;
  detail: string;
  /** sitting_phone only: at least one pending/confirmed track is "sitting" only by
   * the desk-webcam ASSUMPTION (recognized posture unknown). The UI must say so. */
  assumedSitting?: boolean;
}>;

/** Why a phone run's owner counted as seated. */
export type PhoneBasis = 'recognized' | 'desk-assumed';

/** Headline and body for the sitting-with-phone banner, on every frame (events
 * have cooldowns, the banner does not). An assumption-based alert never reads as
 * a recognized seated posture. */
export function sittingPhoneBanner(status: BehaviorStatus): readonly [string, string] {
  if (status.assumedSitting) {
    return status.confirmed
      ? ['Cảnh báo cầm điện thoại tại bàn (ngồi là giả định webcam bàn)',
        'Tư thế chưa nhận dạng được; giả định đang ngồi theo chế độ webcam đặt trên bàn. Điện thoại gắn với người này qua nhiều khung hình liên tiếp.']
      : ['Đang xác minh cầm điện thoại tại bàn (ngồi là giả định webcam bàn)',
        'Tư thế chưa nhận dạng được; giả định đang ngồi theo chế độ webcam đặt trên bàn. Đang kiểm tra liên tục để tránh nhận nhầm.'];
  }
  return status.confirmed
    ? ['Cảnh báo: ngồi cầm điện thoại', 'Điện thoại đã được ghép với đúng người đang ngồi qua nhiều khung hình liên tiếp.']
    : ['Đang xác minh ngồi cầm điện thoại', 'Đang kiểm tra liên tục để tránh nhận nhầm vật thể hoặc người bên cạnh.'];
}

export type FrameDecision = Readonly<{
  /** The behaviour whose headline the operator should read. Priority only. */
  headline: BehaviorKind | 'safe' | 'paused';
  level: 'safe' | 'warning' | 'danger';
  behaviors: Readonly<Record<BehaviorKind, BehaviorStatus>>;
  events: readonly BehaviorEvent[];
  /** Set when the frame was not scored at all, with the reason. */
  skipped: string | null;
}>;

type IncidentRecord = { openedAt: number; lastAlertAt: number; lastSeenAt: number;
  /** The person the incident is about; null for camera-wide ones (quality, crowd). */
  trackId: number | null };

/** The knife a person's open run is about: the key it was first seen under, and
 * where it was last seen. */
export type KnifeEvidence = Readonly<{ key: string; box: ObjectBox | null }>;

export type DecisionState = Readonly<{
  phoneHold: HoldTrackerState;
  /** Per phone run (track): what made the owner count as seated when the run was
   * last positive. Kept with the run through unknown grace and lost-track frames,
   * dropped with it, so a held run never switches basis on a frame that carries
   * no posture evidence. */
  phoneBasis: ReadonlyMap<number, PhoneBasis>;
  knifeHold: HoldTrackerState;
  knifeEvidence: ReadonlyMap<number, KnifeEvidence>;
  /** Null, not 0: a monotonic clock legitimately reads 0 on the first frame, and
   * a falsy check there restarted both timers on every frame. */
  crowdSince: number | null;
  qualityReason: FrameQualityReason;
  qualitySince: number | null;
  incidents: ReadonlyMap<string, IncidentRecord>;
}>;

export function createDecisionState(): DecisionState {
  return {
    phoneHold: createHoldTrackerState(),
    phoneBasis: new Map(),
    knifeHold: createHoldTrackerState(),
    knifeEvidence: new Map(),
    crowdSince: null,
    qualityReason: 'ok',
    qualitySince: null,
    incidents: new Map(),
  };
}

const IDLE: BehaviorStatus = Object.freeze({ confirmed: false, pending: false, detail: 'Không đánh giá' });

function idleBehaviors(detail: string): Record<BehaviorKind, BehaviorStatus> {
  const status: BehaviorStatus = { confirmed: false, pending: false, detail };
  return {
    camera_quality: status,
    knife_holder: status,
    intrusion: status,
    sitting_phone: status,
    crowd: status,
  };
}

export function evaluateFrame(
  previous: DecisionState,
  observation: FrameObservation,
  options: DecisionOptions = DEFAULT_DECISION_OPTIONS,
): { state: DecisionState; decision: FrameDecision } {
  const now = observation.frame.captureTime;

  // A frame that is not new pixels cannot be evidence of anything. Pausing
  // rather than resetting keeps a slow stream from losing progress it earned,
  // while a discontinuity (freeze, seek, reconnect, source change) throws the
  // accumulated state away because it no longer describes what we are watching.
  if (observation.frame.status !== 'fresh') {
    const paused = observation.frame.status === 'stale' || observation.frame.status === 'unusable';
    return {
      state: paused ? resetTemporal(previous) : previous,
      decision: {
        headline: 'paused',
        level: paused ? 'warning' : 'safe',
        behaviors: idleBehaviors(paused ? 'Tạm dừng · luồng camera không có khung hình mới' : 'Chờ khung hình mới'),
        events: [],
        skipped: observation.frame.status,
      },
    };
  }
  if (observation.frame.discontinuity) previous = resetTemporal(previous);

  const events: BehaviorEvent[] = [];
  let state = previous;

  // --- Camera quality -------------------------------------------------------
  const nextReason = observation.quality.compromised ? observation.quality.reason : 'ok';
  const qualitySince = nextReason === 'ok'
    ? null
    : state.qualityReason !== nextReason || state.qualitySince === null ? now : state.qualitySince;
  state = { ...state, qualityReason: nextReason, qualitySince };
  const qualityConfirmed = qualitySince !== null && now - qualitySince >= options.cameraQualityConfirmMs;

  if (observation.quality.compromised) {
    // An unusable image cannot support any behaviour claim, so report quality and
    // discard behaviour timers rather than letting the noise in a dark or glared
    // frame accumulate toward an alert.
    state = { ...resetTemporal(state), qualityReason: nextReason, qualitySince };
    const emitted = recordIncident(state, {
      behavior: 'camera_quality',
      cameraId: observation.cameraId,
      trackId: null,
      level: 'warning',
      label: 'Cảnh báo camera bị che, quá tối hoặc lóa sáng',
      confidence: null,
      confidenceBasis: 'not_a_model_score',
      reason: `chất lượng khung hình "${nextReason}" liên tục ${Math.round(now - (qualitySince ?? now))}ms`,
      evidenceKey: nextReason,
      observation,
      now,
      confirmed: qualityConfirmed,
      options,
    });
    state = emitted.state;
    if (emitted.event) events.push(emitted.event);
    return {
      state,
      decision: {
        headline: 'camera_quality',
        level: 'warning',
        behaviors: {
          ...idleBehaviors('Không đánh giá · ảnh không đủ chất lượng'),
          camera_quality: {
            confirmed: qualityConfirmed,
            pending: !qualityConfirmed,
            detail: `${qualityConfirmed ? 'Không đạt' : 'Đang kiểm tra'} · ${nextReason}`,
          },
        },
        events,
        skipped: null,
      },
    };
  }
  state = clearIncidents(state, 'camera_quality', now, options);

  const peopleById = new Map(observation.people.map((person) => [person.trackId, person]));

  // --- Knife holding (own pipeline, never nested in another behaviour) ------
  // One knife per person: the one that continues that person's open run if
  // there is one, otherwise the most confident. Two candidates on one person
  // used to be processed in turn, so a second box could overwrite the first
  // one's verdict.
  const heldKnifeByTrack = new Map<number, KnifeObservation>();
  for (const knife of observation.knives) {
    if (knife.association !== 'held_candidate' || knife.ownerTrackId === null) continue;
    const current = heldKnifeByTrack.get(knife.ownerTrackId);
    if (!current) { heldKnifeByTrack.set(knife.ownerTrackId, knife); continue; }
    const previous = state.knifeEvidence.get(knife.ownerTrackId);
    const continues = (item: KnifeObservation) => previous !== undefined && sameKnife(previous, item);
    if ((continues(knife) && !continues(current)) || (continues(knife) === continues(current) && knife.score > current.score)) {
      heldKnifeByTrack.set(knife.ownerTrackId, knife);
    }
  }

  const knifeObservations = new Map<number, HoldObservation>();
  const knifeEvidence = new Map<number, KnifeEvidence>();
  for (const person of observation.people) {
    // A scan that did not find the knife a person was holding is weak evidence
    // that they put it down: the detector misses ~40% of knives it is shown.
    // Their open run is bridged for `knifeMissGraceMs` instead of discarded.
    knifeObservations.set(person.trackId, state.knifeHold.tracks.has(person.trackId) ? 'unknown' : 'negative');
  }
  for (const [trackId, knife] of heldKnifeByTrack) {
    const previous = state.knifeEvidence.get(trackId);
    if (previous && !sameKnife(previous, knife)) {
      // A different knife on the same person starts a new run instead of
      // inheriting the confirmation progress of the object that left.
      knifeObservations.set(trackId, 'negative');
      knifeEvidence.set(trackId, { key: knife.evidenceKey, box: knife.box ?? null });
      continue;
    }
    knifeObservations.set(trackId, 'positive');
    knifeEvidence.set(trackId, { key: previous?.key ?? knife.evidenceKey, box: knife.box ?? previous?.box ?? null });
  }
  for (const [trackId, observationState] of knifeObservations) {
    // People we cannot see this frame carry no evidence either way.
    if (!peopleById.has(trackId) && observationState === 'negative') knifeObservations.set(trackId, 'unknown');
  }
  const knifeUpdate = updateHoldTracker(state.knifeHold, knifeObservations, now, {
    confirmMs: options.knifeConfirmMs,
    unknownGraceMs: options.knifeMissGraceMs ?? DEFAULT_KNIFE_MISS_GRACE_MS,
  });
  // Keep the identity of a run that is being bridged, so the knife that comes
  // back is recognised as the same one and its incident is not reopened.
  for (const trackId of knifeUpdate.entries.keys()) {
    const previous = state.knifeEvidence.get(trackId);
    if (!knifeEvidence.has(trackId) && previous) knifeEvidence.set(trackId, previous);
  }
  state = { ...state, knifeHold: knifeUpdate.state, knifeEvidence };

  const knifeHolders = [...heldKnifeByTrack.values()];
  for (const knife of knifeHolders) {
    const trackId = knife.ownerTrackId as number;
    const entry = knifeUpdate.entries.get(trackId);
    const evidenceKey = knifeEvidence.get(trackId)?.key ?? knife.evidenceKey;
    const emitted = recordIncident(state, {
      behavior: 'knife_holder',
      cameraId: observation.cameraId,
      trackId,
      level: 'danger',
      label: `Nguy hiểm: người #${trackId} đang cầm dao`,
      confidence: knife.score,
      confidenceBasis: 'knife_detection_score',
      reason: `dao gắn với người #${trackId} liên tục ${Math.round(entry?.heldMs ?? 0)}ms (ngưỡng ${options.knifeConfirmMs}ms)`,
      evidenceKey,
      observation,
      now,
      confirmed: Boolean(entry?.confirmed),
      options,
    });
    state = emitted.state;
    if (emitted.event) events.push(emitted.event);
  }
  const knifeConfirmed = knifeUpdate.confirmed.length > 0;
  // A bridged run still owns its incident. Otherwise incidentClearMs can expire
  // before knifeMissGraceMs and the same run re-alerts when its knife returns.
  state = retainIncidents(state, 'knife_holder', new Set(knifeUpdate.entries.keys()), now, options);

  // --- Intrusion -----------------------------------------------------------
  for (const trackId of observation.intrusionTrackIds) {
    const person = peopleById.get(trackId);
    const emitted = recordIncident(state, {
      behavior: 'intrusion',
      cameraId: observation.cameraId,
      trackId,
      level: 'warning',
      label: `Xâm nhập vùng giám sát · người #${trackId}`,
      confidence: person?.detectionScore ?? null,
      confidenceBasis: person ? 'person_detection_score' : 'not_a_model_score',
      reason: 'điểm chân người nằm trong vùng giám sát đủ thời gian xác nhận',
      evidenceKey: 'zone',
      observation,
      now,
      // spatial-events.ts owns the dwell confirmation; a track listed as active
      // is already confirmed there.
      confirmed: true,
      options,
    });
    state = emitted.state;
    if (emitted.event) events.push(emitted.event);
  }
  state = retainIncidents(state, 'intrusion', new Set(observation.intrusionTrackIds), now, options);

  // --- Sitting with a phone ------------------------------------------------
  const phoneObservations = new Map<number, HoldObservation>();
  for (const person of observation.people) {
    // Someone whose posture we have not resolved is not evidence that they are
    // not sitting with a phone. Nor is one frame in which the detector missed
    // the phone of someone still sitting: the COCO phone class finds roughly
    // three phones in four per frame on held-object footage (OD-WeaponDetection
    // Sohas), so a miss bridges for `unknownGraceMs` (uncredited) instead of
    // restarting the 1.5s run. Standing up is real evidence and still ends it.
    const missedWhileSitting = person.posture === 'sitting' && state.phoneHold.tracks.has(person.trackId);
    phoneObservations.set(person.trackId, person.posture === 'unknown' || missedWhileSitting ? 'unknown' : 'negative');
  }
  const phoneByTrack = new Map<number, PhoneObservation>();
  for (const phone of observation.phones) {
    if (phone.association !== 'held_candidate' || phone.ownerTrackId === null) continue;
    const owner = peopleById.get(phone.ownerTrackId);
    if (!owner) continue;
    if (owner.posture === 'sitting' || (owner.posture === 'unknown' && owner.deskAssumedSitting)) {
      phoneObservations.set(phone.ownerTrackId, 'positive');
      phoneByTrack.set(phone.ownerTrackId, phone);
    } else if (owner.posture === 'unknown') {
      phoneObservations.set(phone.ownerTrackId, 'unknown');
    }
  }
  const phoneUpdate = updateHoldTracker(state.phoneHold, phoneObservations, now, {
    confirmMs: options.phoneConfirmMs,
    unknownGraceMs: options.unknownGraceMs,
  });
  // Basis per live run: refreshed only by a positive frame, carried otherwise,
  // gone when the hold tracker drops the run (negative, grace expired, reset).
  const phoneBasis = new Map<number, PhoneBasis>();
  for (const trackId of phoneUpdate.entries.keys()) {
    if (phoneByTrack.has(trackId)) {
      phoneBasis.set(trackId, peopleById.get(trackId)?.posture === 'sitting' ? 'recognized' : 'desk-assumed');
    } else {
      const previous = state.phoneBasis.get(trackId);
      if (previous) phoneBasis.set(trackId, previous);
    }
  }
  const assumedRun = (trackId: number) => phoneBasis.get(trackId) === 'desk-assumed';
  state = { ...state, phoneHold: phoneUpdate.state, phoneBasis };

  for (const [trackId, phone] of phoneByTrack) {
    const entry = phoneUpdate.entries.get(trackId);
    const assumed = assumedRun(trackId);
    const emitted = recordIncident(state, {
      behavior: 'sitting_phone',
      cameraId: observation.cameraId,
      trackId,
      level: 'warning',
      label: assumed
        ? `Cảnh báo cầm điện thoại tại bàn · người #${trackId} (ngồi là giả định theo chế độ webcam đặt trên bàn)`
        : `Cảnh báo ngồi cầm điện thoại · người #${trackId}`,
      confidence: phone.score,
      confidenceBasis: 'phone_detection_score',
      reason: assumed
        ? `người #${trackId}: tư thế CHƯA nhận dạng được (thân bị khung cắt), giả định đang ngồi vì bật chế độ webcam đặt trên bàn; điện thoại gắn với track này liên tục ${Math.round(entry?.heldMs ?? 0)}ms (ngưỡng ${options.phoneConfirmMs}ms)`
        : `người #${trackId} ở tư thế ngồi, điện thoại gắn với track này liên tục ${Math.round(entry?.heldMs ?? 0)}ms (ngưỡng ${options.phoneConfirmMs}ms)`,
      evidenceKey: 'sitting-phone',
      observation,
      now,
      confirmed: Boolean(entry?.confirmed),
      options,
    });
    state = emitted.state;
    if (emitted.event) events.push(emitted.event);
  }
  state = retainIncidents(state, 'sitting_phone', new Set(phoneByTrack.keys()), now, options);

  // --- Crowd ---------------------------------------------------------------
  // Only people nobody recognised count: enrolled people (household, staff)
  // standing together are not a crowd to warn about.
  const unrecognised = observation.people.filter((person) => !person.knownName);
  const knownNames = [...new Set(observation.people.flatMap((person) => person.knownName ? [person.knownName] : []))];
  const crowded = unrecognised.length >= options.crowdPersonThreshold;
  const crowdSince = crowded ? (state.crowdSince ?? now) : null;
  state = { ...state, crowdSince };
  const crowdConfirmed = crowdSince !== null && now - crowdSince >= options.crowdConfirmMs;
  if (crowded) {
    const lowest = Math.min(...unrecognised.map((person) => person.detectionScore));
    const known = knownNames.length ? `, ngoài ra ${knownNames.length} người quen: ${knownNames.join(', ')}` : '';
    const emitted = recordIncident(state, {
      behavior: 'crowd',
      cameraId: observation.cameraId,
      trackId: null,
      level: 'warning',
      label: `Cảnh báo đông người: ít nhất ${unrecognised.length} người chưa nhận ra${known}`,
      confidence: lowest,
      confidenceBasis: 'min_person_detection_score',
      reason: `${unrecognised.length} người chưa nhận ra / ${observation.people.length} người (ngưỡng ${options.crowdPersonThreshold}) duy trì ${Math.round(now - (crowdSince ?? now))}ms`,
      evidenceKey: 'crowd',
      observation,
      now,
      confirmed: crowdConfirmed,
      options,
    });
    state = emitted.state;
    if (emitted.event) events.push(emitted.event);
  } else {
    state = clearIncidents(state, 'crowd', now, options);
  }

  // --- Headline (display priority only; nothing above was gated by it) -----
  const intrusionActive = observation.intrusionTrackIds.length > 0;
  const phonePending = phoneUpdate.entries.size > 0;
  // A confirmed knife run that is bridging one missed scan is still the incident
  // the operator is looking at; it must not drop to a lower headline and back.
  const headline: FrameDecision['headline'] = knifeHolders.length || knifeConfirmed
    ? 'knife_holder'
    : intrusionActive
      ? 'intrusion'
      : phoneUpdate.confirmed.length || phonePending
        ? 'sitting_phone'
        : crowded
          ? 'crowd'
          : 'safe';
  const level: FrameDecision['level'] = knifeConfirmed
    ? 'danger'
    : knifeHolders.length || intrusionActive || phoneUpdate.confirmed.length || crowdConfirmed
      ? 'warning'
      : 'safe';

  return {
    state,
    decision: {
      headline,
      level,
      behaviors: {
        camera_quality: { confirmed: false, pending: false, detail: 'Tốt' },
        knife_holder: {
          confirmed: knifeConfirmed,
          pending: knifeHolders.length > 0 && !knifeConfirmed,
          detail: knifeHolders.length
            ? `${knifeHolders.length} trường hợp dao gắn với người`
            : knifeConfirmed
              ? 'Đang theo dõi người cầm dao · lần quét này chưa thấy lại dao'
              : observation.knives.length
                ? `${observation.knives.length} vật thể dao trong khung hình · chưa gắn với người`
                : 'Không phát hiện',
        },
        intrusion: {
          confirmed: intrusionActive,
          pending: false,
          detail: observation.zoneEnabled
            ? intrusionActive ? `${observation.intrusionTrackIds.length} người trong vùng` : 'Đang giám sát · chưa có xâm nhập'
            : 'Đã tắt',
        },
        sitting_phone: {
          confirmed: phoneUpdate.confirmed.length > 0,
          pending: phonePending && phoneUpdate.confirmed.length === 0,
          assumedSitting: [...phoneUpdate.entries.keys()].some(assumedRun),
          detail: phoneUpdate.confirmed.length
            ? phoneUpdate.confirmed.some(assumedRun)
              ? `${phoneUpdate.confirmed.length} người cầm điện thoại tại bàn (ngồi là giả định webcam bàn)`
              : `${phoneUpdate.confirmed.length} người ngồi cầm điện thoại`
            : phonePending
              ? [...phoneUpdate.entries.keys()].some(assumedRun)
                ? 'Đang xác minh cầm điện thoại tại bàn (ngồi là giả định webcam bàn)'
                : 'Đang xác minh ngồi cầm điện thoại'
              : 'Không phát hiện',
        },
        crowd: {
          confirmed: crowdConfirmed,
          pending: crowded && !crowdConfirmed,
          detail: `${observation.people.length} người`,
        },
      },
      events,
      skipped: null,
    },
  };
}

/** Whether a held-knife observation is the knife a person's open run is about.
 *
 * Judged from position when both boxes are known. The owner is already the same
 * tracked person, so the only thing to rule out is a *different* object in a
 * different place; a knife moving with the hand between two scans ~0.8s apart is
 * the same knife. "Same place" is therefore generous: overlapping boxes, or
 * centres within twice the larger box's diagonal. Without boxes (older callers,
 * hand-written observations) it falls back to comparing keys. */
export function sameKnife(previous: KnifeEvidence, knife: KnifeObservation): boolean {
  const current = knife.box;
  if (!previous.box || !current) return previous.key === knife.evidenceKey;
  const a = previous.box;
  const overlapX = Math.min(a.x2, current.x2) - Math.max(a.x1, current.x1);
  const overlapY = Math.min(a.y2, current.y2) - Math.max(a.y1, current.y1);
  if (overlapX > 0 && overlapY > 0) return true;
  const diagonal = (box: ObjectBox) => Math.hypot(box.x2 - box.x1, box.y2 - box.y1);
  const reach = 2 * Math.max(diagonal(a), diagonal(current));
  const distance = Math.hypot(
    (a.x1 + a.x2) / 2 - (current.x1 + current.x2) / 2,
    (a.y1 + a.y2) / 2 - (current.y1 + current.y2) / 2,
  );
  return distance <= reach;
}

/** Discard everything time-based. Used when the frame cannot be trusted, not as
 * part of normal operation.
 *
 * Person incidents go too. Every caller of this is a point where the dashboard
 * also restarts its person tracker, and track ids are reissued from #1: an open
 * incident of the old #1 kept its reminder cooldown and silently swallowed the
 * first alert of whoever became #1 next. Camera-wide incidents stay. */
export function resetTemporal(state: DecisionState): DecisionState {
  const incidents = new Map([...state.incidents].filter(([, record]) => record.trackId === null));
  return {
    ...state,
    phoneHold: createHoldTrackerState(),
    phoneBasis: new Map(),
    knifeHold: createHoldTrackerState(),
    knifeEvidence: new Map(),
    crowdSince: null,
    incidents,
  };
}

type IncidentInput = {
  behavior: BehaviorKind;
  cameraId: string;
  trackId: number | null;
  level: AlertLevel;
  label: string;
  confidence: number | null;
  confidenceBasis: ConfidenceBasis;
  reason: string;
  evidenceKey: string;
  observation: FrameObservation;
  now: number;
  confirmed: boolean;
  options: DecisionOptions;
};

function incidentKeyOf(input: Pick<IncidentInput, 'cameraId' | 'behavior' | 'trackId' | 'evidenceKey'>) {
  // Camera, behaviour, person and the object that caused it. Every part matters:
  // without the track, two people sitting with phones share one cooldown; without
  // the behaviour, a knife alert silences a crowd alert; without the evidence key,
  // a replacement object inherits the previous one's open incident.
  return `${input.cameraId}|${input.behavior}|${input.trackId ?? '-'}|${input.evidenceKey}`;
}

function recordIncident(
  state: DecisionState,
  input: IncidentInput,
): { state: DecisionState; event: BehaviorEvent | null } {
  const key = incidentKeyOf(input);
  const incidents = new Map(state.incidents);
  const existing = incidents.get(key);
  if (!input.confirmed) {
    // Keep the incident alive so a confirmed condition that dips for one frame
    // does not re-alert, but do not open one for a condition never confirmed.
    if (existing) incidents.set(key, { ...existing, lastSeenAt: input.now });
    return { state: { ...state, incidents }, event: null };
  }
  const reminder = Boolean(existing);
  if (existing && input.now - existing.lastAlertAt < input.options.incidentReminderMs) {
    incidents.set(key, { ...existing, lastSeenAt: input.now });
    return { state: { ...state, incidents }, event: null };
  }
  incidents.set(key, {
    openedAt: existing?.openedAt ?? input.now,
    lastAlertAt: input.now,
    lastSeenAt: input.now,
    trackId: input.trackId,
  });
  const event: BehaviorEvent = {
    behavior: input.behavior,
    cameraId: input.cameraId,
    trackId: input.trackId,
    level: input.level,
    label: input.label,
    confidence: input.confidence,
    confidenceBasis: input.confidenceBasis,
    reason: input.reason,
    frameId: input.observation.frame.frameId,
    mediaTime: input.observation.frame.mediaTime,
    captureTime: input.observation.frame.captureTime,
    modelVersion: input.observation.modelVersion,
    configVersion: input.observation.configVersion,
    incidentKey: key,
    reminder,
  };
  return { state: { ...state, incidents }, event };
}

/** Close incidents of one behaviour whose condition has been gone long enough,
 * so the same person re-offending later is a new event rather than a silent
 * continuation of the old one. */
function clearIncidents(
  state: DecisionState,
  behavior: BehaviorKind,
  now: number,
  options: DecisionOptions,
): DecisionState {
  const incidents = new Map(state.incidents);
  for (const [key, record] of incidents) {
    if (!key.includes(`|${behavior}|`)) continue;
    if (now - record.lastSeenAt >= options.incidentClearMs) incidents.delete(key);
  }
  return { ...state, incidents };
}

/** Same as `clearIncidents`, but only for tracks absent from this frame. */
function retainIncidents(
  state: DecisionState,
  behavior: BehaviorKind,
  activeTrackIds: ReadonlySet<number>,
  now: number,
  options: DecisionOptions,
): DecisionState {
  const incidents = new Map(state.incidents);
  for (const [key, record] of incidents) {
    if (!key.includes(`|${behavior}|`)) continue;
    const trackId = Number(key.split('|')[2]);
    if (Number.isFinite(trackId) && activeTrackIds.has(trackId)) continue;
    if (now - record.lastSeenAt >= options.incidentClearMs) incidents.delete(key);
  }
  return { ...state, incidents };
}

export { IDLE as IDLE_BEHAVIOR_STATUS };

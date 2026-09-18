/**
 * How often the same thing may be collected.
 *
 * The selector answers "is this frame worth learning from". On its own that is
 * not enough, because the answer is stable over time: one person sitting with a
 * phone for thirty seconds is a near-threshold hard example on every one of the
 * ~300 frames that person is in view. Collected naively, one incident becomes
 * three hundred nearly identical rows, the review queue becomes unusable, and
 * the dataset that eventually comes out of it is three hundred copies of one
 * moment weighted as if it were three hundred moments.
 *
 * So: one incident, a handful of samples. The rules are
 *
 *  - a cooldown per dedup key, so repeats of the same thing are spaced out;
 *  - a cap per key inside a rolling window, so a long incident cannot drip past
 *    the cooldown for ever;
 *  - a global cap per window, so a busy scene with many keys cannot do together
 *    what no single key is allowed to do alone;
 *  - and two escapes, because suppressing everything would throw away the frames
 *    most worth having: a reason the key has not produced before, and a large
 *    move in confidence, both still subject to a hard floor and the caps.
 *
 * State is threaded in and out rather than held in a module. That is what makes
 * this testable at all — a policy that owns a clock and a Map can only be
 * observed by waiting, and a policy that can only be observed by waiting does
 * not get tested.
 */

import type { CandidateReason } from './candidate.ts';

export type PolicyOptions = Readonly<{
  /** Minimum gap between two samples sharing a dedup key. */
  cooldownMs: number;
  /** Hard floor an escape cannot go below, so "a new reason every frame" still
   * cannot become a sample every frame. */
  minimumIntervalMs: number;
  /** Confidence change from the last accepted sample for this key that is worth
   * a fresh sample even inside the cooldown. */
  confidenceDeltaEscape: number;
  /** Rolling window the two caps are counted over. */
  windowMs: number;
  /** Most samples one key may produce inside the window. */
  maxSamplesPerKey: number;
  /** Most samples every key together may produce inside the window. */
  maxSamplesPerWindow: number;
  /** Keys kept in memory. A long-running tab watching a busy scene would
   * otherwise grow one entry per track for ever. */
  maxTrackedKeys: number;
}>;

export const DEFAULT_POLICY_OPTIONS: PolicyOptions = Object.freeze({
  cooldownMs: 15_000,
  minimumIntervalMs: 3_000,
  confidenceDeltaEscape: 0.2,
  windowMs: 300_000,
  maxSamplesPerKey: 4,
  maxSamplesPerWindow: 40,
  maxTrackedKeys: 200,
});

type KeyRecord = Readonly<{
  /** Timestamps of accepted samples for this key, newest last, pruned to the
   * window. Counting entries rather than keeping a counter means the cap is a
   * rolling one and needs no reset tick. */
  acceptedAt: readonly number[];
  lastConfidence: number;
  /** Reasons this key has ever produced. A reason absent from this set is new
   * information about the key, which is the first escape. */
  seenReasons: ReadonlySet<CandidateReason>;
}>;

export type PolicyState = Readonly<{ keys: ReadonlyMap<string, KeyRecord> }>;

export function createPolicyState(): PolicyState {
  return { keys: new Map() };
}

export type DedupIdentity = Readonly<{
  cameraId: string;
  model: string;
  label: string;
  /** The tracked object this is about. Null is a legitimate value — scene-level
   * predictions (crowd, camera quality) belong to no track — and is not treated
   * as "unknown track", which would merge every untracked prediction on a camera
   * into one key. */
  trackId?: number | null;
  /** Fallback identity when there is no track: a zone name, an evidence key, or
   * anything else stable for the same object across frames. */
  evidenceKey?: string;
}>;

/**
 * The identity two samples must share to count as the same thing.
 *
 * Camera, model and label are always in it. The fourth part is the track when
 * there is one, because that is what actually identifies an object across
 * frames; without a track it falls back to whatever stable key the caller has,
 * and failing that to the camera-wide scene. The fallback is deliberately coarse
 * — over-merging costs a few samples, under-merging costs the whole point of the
 * cap.
 */
export function dedupIdentityKey(identity: DedupIdentity): string {
  const subject = identity.trackId !== undefined && identity.trackId !== null
    ? `track:${identity.trackId}`
    : identity.evidenceKey && identity.evidenceKey.trim()
      ? `evidence:${identity.evidenceKey.trim().toLowerCase()}`
      : 'scene';
  return [
    'v1',
    identity.cameraId.trim().toLowerCase(),
    identity.model.trim().toLowerCase(),
    identity.label.trim().toLowerCase(),
    subject,
  ].join('|');
}

export type PolicyInput = Readonly<{
  identity: DedupIdentity;
  reasons: readonly CandidateReason[];
  confidence: number;
  /** Monotonic milliseconds. The caller passes the frame's capture time so the
   * policy is measured on the same clock as the decision it is throttling. */
  now: number;
}>;

export type PolicyDecision = Readonly<{
  collect: boolean;
  key: string;
  /** Why it was suppressed, for the diagnostics panel and for tests. Null when
   * collected. */
  suppressedBy: 'cooldown' | 'per_key_cap' | 'global_cap' | 'minimum_interval' | null;
  /** Which escape let it through despite the cooldown, if any. */
  escape: 'new_reason' | 'confidence_shift' | null;
}>;

function prune(times: readonly number[], now: number, windowMs: number): number[] {
  const floor = now - windowMs;
  return times.filter((time) => time > floor);
}

/** Total accepted samples across every key inside the window. */
function windowTotal(keys: ReadonlyMap<string, KeyRecord>, now: number, windowMs: number): number {
  let total = 0;
  for (const record of keys.values()) total += prune(record.acceptedAt, now, windowMs).length;
  return total;
}

/** Drop the keys idle longest once the map outgrows its ceiling. Bounded memory
 * matters here because this state lives in a browser tab that may stay open for
 * days. */
function boundKeys(keys: Map<string, KeyRecord>, limit: number): Map<string, KeyRecord> {
  if (keys.size <= limit) return keys;
  const lastSeen = (record: KeyRecord) => record.acceptedAt.at(-1) ?? 0;
  const ordered = [...keys.entries()].sort(([, a], [, b]) => lastSeen(b) - lastSeen(a));
  return new Map(ordered.slice(0, limit));
}

/**
 * Apply the caps to one selected prediction.
 *
 * Only called for predictions the selector already said yes to, so a suppressed
 * result means "worth learning from, but we have enough of this one for now" —
 * never "not interesting".
 */
export function applyCollectionPolicy(
  state: PolicyState,
  input: PolicyInput,
  options: Partial<PolicyOptions> = {},
): { state: PolicyState; decision: PolicyDecision } {
  const settings = { ...DEFAULT_POLICY_OPTIONS, ...options };
  const key = dedupIdentityKey(input.identity);
  const keys = new Map(state.keys);
  const existing = keys.get(key);
  const accepted = existing ? prune(existing.acceptedAt, input.now, settings.windowMs) : [];
  const last = accepted.at(-1);

  const refuse = (suppressedBy: PolicyDecision['suppressedBy']): { state: PolicyState; decision: PolicyDecision } => {
    // The refusal is still recorded against the key: the pruned timestamps and
    // the reasons seen so far are written back, so a key does not keep
    // re-deciding from stale state.
    if (existing) keys.set(key, { ...existing, acceptedAt: accepted });
    return { state: { keys: boundKeys(keys, settings.maxTrackedKeys) }, decision: { collect: false, key, suppressedBy, escape: null } };
  };

  // Global cap first. It is the one that protects the queue as a whole, and
  // checking it last would let a burst of new keys past every other rule.
  if (windowTotal(keys, input.now, settings.windowMs) >= settings.maxSamplesPerWindow) return refuse('global_cap');
  if (accepted.length >= settings.maxSamplesPerKey) return refuse('per_key_cap');

  let escape: PolicyDecision['escape'] = null;
  if (last !== undefined && input.now - last < settings.cooldownMs) {
    const newReason = input.reasons.some((reason) => !existing?.seenReasons.has(reason));
    const shifted = existing !== undefined
      && Math.abs(input.confidence - existing.lastConfidence) >= settings.confidenceDeltaEscape;
    if (newReason) escape = 'new_reason';
    else if (shifted) escape = 'confidence_shift';
    else return refuse('cooldown');
    // An escape still respects the floor. Without this, a flickering detector
    // that alternates reasons frame to frame would collect on every frame — the
    // exact failure the cooldown exists to prevent, reintroduced by its own
    // exception.
    if (input.now - last < settings.minimumIntervalMs) return refuse('minimum_interval');
  }

  keys.set(key, {
    acceptedAt: [...accepted, input.now],
    lastConfidence: input.confidence,
    seenReasons: new Set([...(existing?.seenReasons ?? []), ...input.reasons]),
  });
  return {
    state: { keys: boundKeys(keys, settings.maxTrackedKeys) },
    decision: { collect: true, key, suppressedBy: null, escape },
  };
}

/**
 * The key the server stores and uniquely indexes.
 *
 * Same shape as the video-event dedup key in lib/video-search/event-store.ts and
 * for the same reason: the browser-side policy above is one tab's opinion, and
 * two tabs (or two devices) watching one camera each hold their own. Bucketing
 * the identity by time gives both of them the same string for the same moment,
 * so the unique index makes the second write a no-op instead of a duplicate row.
 *
 * The bucket is coarse — the cooldown, not the frame — because its job is to
 * merge near-simultaneous writes, not to be a second cooldown.
 */
export function storageDedupKey(
  identity: DedupIdentity,
  capturedAtMs: number,
  bucketMs = DEFAULT_POLICY_OPTIONS.cooldownMs,
): string {
  const bucket = Math.floor(capturedAtMs / Math.max(1, bucketMs));
  return `${dedupIdentityKey(identity)}|${bucket}`;
}

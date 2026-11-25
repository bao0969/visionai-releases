/**
 * Getting a confirmed event off the device and knowing whether it arrived.
 *
 * The previous code fired three `fetch` calls per alert and looked at none of
 * the results: `persistHistory` swallowed both outcomes into `undefined`, the
 * search-index POST had a bare `.catch(() => {})`, and no call checked
 * `response.ok`. A 401 from an expired session, a 413 from an oversized
 * snapshot and a 500 from the store were therefore indistinguishable from
 * success — the alert appeared in the operator's list as if it had been saved,
 * and was gone on the next reload.
 *
 * What this module guarantees:
 *  - `response.ok` decides success; the body's `error` field is surfaced.
 *  - Retries are finite and only for failures that can plausibly succeed later
 *    (network error, 429, 5xx). A 400/401/413 is a bug or an expired session;
 *    retrying it just delays the report.
 *  - The idempotency key is derived from the event, so a retry — or a second
 *    attempt after a reload — replaces the same row instead of adding one.
 *  - Delivery state is returned, never hidden, so the UI can show "not yet
 *    synced" instead of implying the record is safe.
 */

export type DeliveryTarget = 'alert_history' | 'video_index' | 'notification';

export type FetchResponseLike = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
};

export type FetchLike = (url: string, init: {
  method: string;
  credentials: 'same-origin';
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}) => Promise<FetchResponseLike>;

export type DeliveryEnvironment = Readonly<{
  fetch: FetchLike;
  sleep(ms: number): Promise<void>;
  /** Delay before each retry. Its length is the retry budget. */
  retryDelaysMs?: readonly number[];
  /** How long one attempt may take before it counts as a network failure. */
  attemptTimeoutMs?: number;
}>;

export type DeliveryResult = Readonly<{
  target: DeliveryTarget;
  ok: boolean;
  status: number | null;
  attempts: number;
  error: string | null;
  idempotencyKey: string;
  /** True when the failure could succeed on a later attempt but the budget ran
   * out, as opposed to a request the server will always reject. */
  retryable: boolean;
  queued?: boolean;
}>;

const DEFAULT_RETRY_DELAYS_MS = [400, 1_200, 3_000] as const;
/** Deliveries run one after another on the dashboard, so a request that never
 * answers held up every later alert, its history row and its Telegram push.
 * Generous for a slow mobile link and Telegram's own 8 s limit on the server. */
const DEFAULT_ATTEMPT_TIMEOUT_MS = 20_000;

class AttemptTimeout extends Error {
  constructor() { super('Máy chủ không phản hồi kịp khi gửi cảnh báo.'); this.name = 'AttemptTimeout'; }
}

/** Resolves with the fetch, or rejects once the deadline passes even if the
 * fetch ignores the abort signal. */
export async function withDeadline<T>(start: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new AttemptTimeout()); }, timeoutMs);
  });
  try {
    return await Promise.race([start(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** A notification is delivered when the server says it was sent, not when the
 * request merely succeeded. */
async function notificationError(response: FetchResponseLike) {
  try {
    const payload = await response.json() as { sent?: unknown; queued?: unknown; reason?: unknown; detail?: unknown; error?: unknown };
    if (response.ok && payload?.sent === true) return { error: null };
    const queued = response.status === 202 && payload?.queued === true;
    if (typeof payload?.detail === 'string' && payload.detail.trim()) return { error: payload.detail.trim().slice(0, 300), queued };
    if (typeof payload?.error === 'string' && payload.error.trim()) return { error: payload.error.trim().slice(0, 300), queued };
    return { error: typeof payload?.reason === 'string' ? `Không gửi được thông báo (${payload.reason}).` : 'Không gửi được thông báo.', queued };
  } catch {
    return { error: 'Không gửi được thông báo.' };
  }
}

/** Stable across retries, reloads and processes: same event, same key.
 *
 * `captureTime` is deliberately not part of it — that is a `performance.now()`
 * reading which restarts at zero on reload, so two unrelated events could share
 * one. `occurredAt` is wall-clock and `frameId` separates events inside the
 * same millisecond. */
export function deliveryIdempotencyKey(event: Readonly<{
  cameraId: string;
  behavior: string;
  trackId: number | null;
  occurredAt: string;
  frameId: number;
}>) {
  const material = [event.cameraId, event.behavior, event.trackId ?? '-', event.occurredAt, event.frameId].join('|');
  return `evt_${fnv1a32(material)}_${fnv1a32(material.split('').reverse().join(''))}`;
}

/** 32-bit FNV-1a. Used for a collision-resistant-enough event id, not security:
 * the inputs are already unique, the hash only makes them a fixed-width key. */
function fnv1a32(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function retryableStatus(status: number) {
  return status === 408 || status === 429 || status >= 500;
}

async function errorMessage(response: FetchResponseLike) {
  try {
    const payload = await response.json() as { error?: unknown };
    if (typeof payload?.error === 'string' && payload.error.trim()) return payload.error.trim();
  } catch {
    // A body that is not JSON tells us nothing extra; the status still does.
  }
  return `HTTP ${response.status}`;
}

export async function deliverJson(
  env: DeliveryEnvironment,
  target: DeliveryTarget,
  url: string,
  body: unknown,
  idempotencyKey: string,
  method = 'POST',
): Promise<DeliveryResult> {
  const delays = env.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  let attempts = 0;
  let lastStatus: number | null = null;
  let lastError = 'Không gửi được cảnh báo.';
  let retryable = true;

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    attempts += 1;
    try {
      // The body is read inside the deadline too: headers can arrive and the
      // body then stall, which would hold the delivery queue just the same.
      const outcome = await withDeadline(async (signal) => {
        const response = await env.fetch(url, {
          method,
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify(body),
          signal,
        });
        if (target === 'notification') return { response, ...await notificationError(response) };
        return { response, error: response.ok ? null : await errorMessage(response), queued: false };
      }, env.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS);
      const response = outcome.response;
      lastStatus = response.status;
      if (response.ok) {
        if (outcome.error === null) {
          return { target, ok: true, status: response.status, attempts, error: null, idempotencyKey, retryable: false };
        }
        // For a queued response, delivery has moved to the desktop outbox.
        return { target, ok: false, status: response.status, attempts, error: outcome.error, idempotencyKey, retryable: false,
          ...(outcome.queued ? { queued: true } : {}) };
      }
      lastError = outcome.error ?? `HTTP ${response.status}`;
      retryable = retryableStatus(response.status);
      if (!retryable) break;
    } catch (reason) {
      // A thrown fetch is a transport failure: worth another try.
      lastStatus = null;
      lastError = reason instanceof Error ? reason.message : 'Lỗi mạng khi gửi cảnh báo.';
      retryable = true;
    }
    const delay = delays[attempt];
    if (delay === undefined) break;
    await env.sleep(delay);
  }

  return { target, ok: false, status: lastStatus, attempts, error: lastError, idempotencyKey, retryable };
}

export type AlertDeliveryPayload = Readonly<{
  id: string;
  label: string;
  level: 'warning' | 'danger';
  time: string;
  occurredAt: string;
  cameraId: string;
  cameraName: string;
  image?: string;
  reminder?: boolean;
  /** Who did it (lib/ai/person-identity.ts describeIdentity), when known. */
  person?: string;
  /**
   * The seconds before the alert, cut from what the player already received.
   *
   * The bytes do not go to the server. Evidence images are capped at half a
   * megabyte for a reason — a hosted database is not video storage — and a clip
   * is measured in megabytes. What is recorded is that a clip existed and what
   * it covers, so a reviewer searching the index learns there is footage to ask
   * for rather than being told, as the search endpoint used to tell everyone,
   * that clips are simply unavailable.
   */
  clip?: Readonly<{
    startMs: number;
    endMs: number;
    byteLength: number;
  }>;
  /** Event metadata carried into the search index so a reviewer can find the
   * exact frame a decision was made on. */
  evidence: Readonly<{
    behavior: string;
    trackId: number | null;
    frameId: number;
    mediaTime: number;
    confidence: number | null;
    confidenceBasis: string;
    reason: string;
    modelVersion: string;
    configVersion: string;
  }>;
}>;

export type AlertDeliveryReport = Readonly<{
  idempotencyKey: string;
  results: readonly DeliveryResult[];
  /** False when any required target failed. The notification is best-effort and
   * does not make the delivery unsynced. */
  synced: boolean;
}>;

/** Deliver one alert to history, the search index and (for danger) push.
 *
 * History and indexing run sequentially so a single expired session produces one
 * readable failure per store rather than a burst. None of them may throw: a
 * storage problem must not stop on-device detection, which is why the result is
 * reported instead.
 *
 * The push for a danger alert starts first and runs alongside them. It used to
 * wait for both writes, each a round trip to the database (about 0.9s from the
 * Singapore functions to Turso, measured) plus up to 4.6s of retries, so the
 * one message meant to reach someone at once was the last thing sent.
 */
/** Absent rather than false when there is no clip: a recorded `false` would
 * claim the camera was asked and had nothing, which is a different statement
 * from never having been asked. */
function clipAttributes(clip: AlertDeliveryPayload['clip']) {
  if (!clip) return {};
  return {
    clip_available: true,
    clip_start_ms: clip.startMs,
    clip_end_ms: clip.endMs,
    clip_duration_ms: Math.max(0, clip.endMs - clip.startMs),
    clip_bytes: clip.byteLength,
  };
}

/** Start the urgent branch at confirmation time, before entering the ordered
 * history mutation queue. The same promise is folded into its delivery report. */
/** Danger alerts always notify. A warning notifies when it names who did it
 * (an enrolled person or a stranger): the operator asked to be told what an
 * identified person does, not only about knives. */
export function startAlertNotification(
  env: DeliveryEnvironment,
  payload: Pick<AlertDeliveryPayload, 'id' | 'label' | 'level' | 'time' | 'image' | 'reminder' | 'person'> & {
    camera?: string;
    behavior?: string;
    desktopPhonePhoto?: boolean;
  },
): Promise<DeliveryResult> | null {
  const sendPhonePhoto = payload.desktopPhonePhoto && payload.behavior === 'sitting_phone' && payload.reminder !== true;
  return payload.level === 'danger' || sendPhonePhoto || (Boolean(payload.person) && !payload.desktopPhonePhoto)
    ? deliverJson(env, 'notification', '/api/alerts/notify', {
      label: payload.label, level: payload.level, time: payload.time, image: payload.image,
      behavior: payload.behavior, reminder: payload.reminder,
      ...(payload.person ? { person: payload.person } : {}),
      ...(payload.camera ? { camera: payload.camera } : {}),
    }, payload.id)
    : null;
}

export async function deliverAlert(
  env: DeliveryEnvironment,
  payload: AlertDeliveryPayload,
  notification: Promise<DeliveryResult> | null = startAlertNotification(env, { ...payload, behavior: payload.evidence.behavior, camera: payload.cameraName }),
): Promise<AlertDeliveryReport> {
  const key = payload.id;
  const results: DeliveryResult[] = [];

  results.push(await deliverJson(env, 'alert_history', '/api/alerts', {
    id: payload.id,
    label: payload.label,
    level: payload.level,
    time: payload.time,
    occurred_at: payload.occurredAt,
    camera_id: payload.cameraId,
    image: payload.image,
  }, key));

  results.push(await deliverJson(env, 'video_index', '/api/video-events/ingest', {
    camera_id: payload.cameraId,
    camera_name: payload.cameraName,
    object_type: payload.evidence.trackId === null ? 'event' : 'person',
    label: payload.label,
    attributes: {
      level: payload.level,
      behavior: payload.evidence.behavior,
      ...(payload.person ? { person: payload.person } : {}),
      track_id: payload.evidence.trackId,
      frame_id: payload.evidence.frameId,
      media_time: payload.evidence.mediaTime,
      confidence_basis: payload.evidence.confidenceBasis,
      reason: payload.evidence.reason,
      model_version: payload.evidence.modelVersion,
      config_version: payload.evidence.configVersion,
      ...clipAttributes(payload.clip),
    },
    zone: payload.evidence.behavior === 'intrusion' ? 'Vùng giám sát' : '',
    // Null rather than 0 when the behaviour has no model score: a hardcoded 0
    // reads downstream as "the model was certain it was wrong".
    confidence: payload.evidence.confidence,
    occurred_at: payload.occurredAt,
    snapshot: payload.image,
  }, key));

  if (notification) results.push(await notification);

  const required = results.filter((result) => result.target !== 'notification');
  return { idempotencyKey: key, results, synced: required.every((result) => result.ok) };
}

export function browserDeliveryEnvironment(): DeliveryEnvironment {
  return {
    fetch: (url, init) => fetch(url, init),
    sleep: (ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); }),
  };
}

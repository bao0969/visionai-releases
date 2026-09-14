/**
 * Lifecycle for one RTSP camera playing into a media element via MSE.
 *
 * Split out of app/desktop-camera.ts and written against injected interfaces
 * rather than `MediaSource`/`window` directly, because every bug it exists to
 * fix is a sequencing bug — a camera dropping after playback started, a stop
 * racing a start, a restart whose old session is still delivering bytes — and
 * none of those can be produced on demand from a real camera.
 *
 * Three rules the previous version broke:
 *
 *  1. Startup settlement is not stream state. `fail()` was guarded by the same
 *     `settled` flag that `succeed()` set, so once the first frames decoded,
 *     every later error — camera unplugged, SourceBuffer error, append failure,
 *     FFmpeg exit — was discarded. The operator kept watching a frozen frame
 *     with a green "ĐANG GIÁM SÁT" badge. Startup now settles a promise once;
 *     runtime failures are reported through `onRuntimeError` for as long as the
 *     session lives.
 *  2. The append queue is bounded, and overflow is not a licence to drop
 *     fragments. Throwing away an arbitrary fMP4 fragment mid-stream leaves the
 *     decoder with a hole it cannot parse past. Over the limit we restart the
 *     session instead, which makes FFmpeg emit a fresh init segment and
 *     keyframe (`+empty_moov+frag_keyframe`), so playback resumes from a point
 *     the decoder can actually start at.
 *  3. A stopped or replaced session never comes back. Data and errors carry the
 *     `sessionId` the main process assigned, and anything stamped with another
 *     one is ignored; reconnect attempts are finite and stop immediately once
 *     `stop()` has been called.
 */

export type RtspDataMessage = { id: string; sessionId: string; chunk: Uint8Array };
export type RtspErrorMessage = { id: string; sessionId: string; message: string };

export type RtspBridgeLike = {
  startCamera(id: string): Promise<{ ok: boolean; sessionId?: string; error?: string }>;
  stopCamera(id: string): Promise<void>;
  onCameraData(listener: (message: RtspDataMessage) => void): () => void;
  onCameraError(listener: (message: RtspErrorMessage) => void): () => void;
};

export type BufferedRangesLike = {
  readonly length: number;
  start(index: number): number;
  end(index: number): number;
};

export type SourceBufferLike = {
  mode: string;
  readonly updating: boolean;
  readonly buffered: BufferedRangesLike;
  appendBuffer(data: ArrayBuffer): void;
  remove(start: number, end: number): void;
  addEventListener(type: 'updateend' | 'error', listener: () => void): void;
};

export type MediaSourceLike = {
  readonly readyState: 'closed' | 'open' | 'ended';
  addSourceBuffer(mime: string): SourceBufferLike;
  addEventListener(type: 'sourceopen', listener: () => void, options?: { once?: boolean }): void;
};

export type MediaElementLike = {
  currentTime: number;
  srcObject: unknown;
  src: string;
  addEventListener(type: string, listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: string, listener: () => void): void;
};

export type RtspEnvironment = {
  bridge: RtspBridgeLike;
  /** A fresh MediaSource plus the object URL that points at it. */
  createMediaSource(): { mediaSource: MediaSourceLike; url: string; revoke(): void };
  isTypeSupported(mime: string): boolean;
  now(): number;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(handle: number): void;
};

export type RtspStreamState = 'starting' | 'playing' | 'reconnecting' | 'stopped' | 'failed';

export type RtspRuntimeFailure = Readonly<{
  message: string;
  /** Whether a reconnect is scheduled. False means this session is over. */
  willReconnect: boolean;
  attempt: number;
}>;

/**
 * Somewhere to keep the fragments that have already been played, so an alert can
 * carry a clip of the seconds before it.
 *
 * Declared structurally rather than imported: this module is the stream, and it
 * stays free of anything it does not need to run. `createClipBuffer()` in
 * lib/video-search/clip-buffer.ts satisfies it.
 */
export type ClipRecorder = {
  setInitSegment(bytes: Uint8Array<ArrayBuffer>): void;
  push(fragment: { bytes: Uint8Array<ArrayBuffer>; timestampMs: number; keyframe: boolean }): void;
  clear(): void;
};

/** FFmpeg is asked for `+frag_keyframe`, so every fragment it emits opens at a
 * keyframe. A chunk that starts a `moof` box is therefore the start of a
 * fragment *and* a point a clip may begin at; the chunks after it are the rest
 * of that same fragment. Without this the socket's arbitrary chunk boundaries
 * would be recorded as if they were fragment boundaries, and a clip cut at one
 * would start mid-GOP. */
export function startsFragment(bytes: Uint8Array<ArrayBuffer>) {
  return bytes.length >= 8
    && bytes[4] === 0x6d && bytes[5] === 0x6f && bytes[6] === 0x6f && bytes[7] === 0x66;
}

export type RtspStreamOptions = {
  env: RtspEnvironment;
  cameraId: string;
  video: MediaElementLike;
  /** Derive the codec string from the init segment rather than guessing it. */
  readCodec(data: Uint8Array): string | null;
  onReady(): void;
  onStartupError(message: string): void;
  onRuntimeError(failure: RtspRuntimeFailure): void;
  onStateChange?(state: RtspStreamState): void;
  startupTimeoutMs?: number;
  /** Bytes waiting to be appended. An MSE append is async; when the main thread
   * is busy the queue is the only place backlog can accumulate. */
  maxQueueBytes?: number;
  /** Age of the oldest queued fragment. A queue that is small but stale means
   * appends have stopped completing, which is just as broken as a large one. */
  maxQueueAgeMs?: number;
  /** Delay before each reconnect attempt. Its length is the attempt budget. */
  reconnectDelaysMs?: readonly number[];
  /** Optional. Given one, the stream hands it every fragment it plays, stamped
   * with the media time the alert path uses, so a clip can be cut later without
   * a second connection to the camera. */
  clipRecorder?: ClipRecorder;
};

export type RtspStreamController = {
  stop(): Promise<void>;
  state(): RtspStreamState;
  /** Diagnostics: bytes currently waiting for the SourceBuffer. */
  queuedBytes(): number;
  reconnectAttempts(): number;
};

// Keep roughly this many seconds behind the play head. A surveillance stream
// runs for hours, and without eviction the SourceBuffer eventually throws
// QuotaExceededError and playback dies with no obvious cause.
const MAX_BACK_BUFFER_S = 20;
const DEFAULT_MAX_QUEUE_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_QUEUE_AGE_MS = 4_000;
// Four attempts over ~15s. Finite on purpose: a camera that has not come back
// by then needs an operator, and an unbounded retry loop hides that.
const DEFAULT_RECONNECT_DELAYS_MS = [500, 1_500, 4_000, 9_000] as const;

type Queued = { bytes: Uint8Array<ArrayBuffer>; queuedAt: number };

export function openRtspStream(options: RtspStreamOptions): RtspStreamController {
  const {
    env, cameraId, video, readCodec,
    onReady, onStartupError, onRuntimeError, onStateChange,
    startupTimeoutMs = 15_000,
    maxQueueBytes = DEFAULT_MAX_QUEUE_BYTES,
    maxQueueAgeMs = DEFAULT_MAX_QUEUE_AGE_MS,
    reconnectDelaysMs = DEFAULT_RECONNECT_DELAYS_MS,
    clipRecorder,
  } = options;

  let state: RtspStreamState = 'starting';
  /** Set once the startup promise has been settled, either way. Deliberately
   * separate from stream state: it only gates `onReady`/`onStartupError`. */
  let startupSettled = false;
  let stopped = false;
  let attempt = 0;
  /** Session the main process is currently feeding us. Anything stamped with a
   * different id belongs to a stream we have already abandoned. */
  let sessionId: string | null = null;
  let attachGeneration = 0;

  let unsubscribers: Array<() => void> = [];
  let revokeUrl: (() => void) | null = null;
  let sourceBuffer: SourceBufferLike | null = null;
  let mediaSource: MediaSourceLike | null = null;
  let header: Uint8Array<ArrayBuffer>[] = [];
  let pending: Queued[] = [];
  let pendingBytes = 0;
  // Chunks of the fragment currently being received. A fragment can arrive split
  // across several socket reads, and only the first of them carries the `moof`.
  let clipChunks: Uint8Array<ArrayBuffer>[] = [];
  let clipFragmentStartedMs = 0;
  let startupTimer: number | null = null;
  let reconnectTimer: number | null = null;

  const setState = (next: RtspStreamState) => {
    if (state === next) return;
    state = next;
    onStateChange?.(next);
  };

  const clearTimer = (handle: number | null) => {
    if (handle !== null) env.clearTimeout(handle);
  };

  /** Release everything belonging to the current attach. Safe to call twice. */
  const detach = () => {
    clearTimer(startupTimer);
    startupTimer = null;
    // A pending reconnect belongs to the attach that scheduled it. Without this,
    // a second failure arriving before the first reconnect fires overwrites the
    // handle and orphans the old timer: it survives stop() — which can only
    // clear the handle the variable still holds — and keeps the stream closure
    // alive until it fires.
    clearTimer(reconnectTimer);
    reconnectTimer = null;
    // Half a fragment is not a fragment. Retained fragments survive a reconnect
    // on purpose — a blip should not erase the seconds before it — but the one
    // still arriving when the stream dropped is incomplete and would corrupt any
    // clip it landed in.
    clipChunks = [];
    for (const off of unsubscribers) off();
    unsubscribers = [];
    revokeUrl?.();
    revokeUrl = null;
    sourceBuffer = null;
    mediaSource = null;
    header = [];
    pending = [];
    pendingBytes = 0;
    sessionId = null;
  };

  const settleStartup = (error: string | null) => {
    if (startupSettled) return;
    startupSettled = true;
    clearTimer(startupTimer);
    startupTimer = null;
    if (error === null) onReady();
    else onStartupError(error);
  };

  /** Report a failure that happened after (or instead of) startup, and decide
   * whether to come back. */
  const failSession = (message: string) => {
    if (stopped) return;
    const generation = attachGeneration;
    detach();
    if (!startupSettled) {
      // Startup has not settled yet, so the caller is still waiting on a
      // promise; one rejection is the whole answer and retrying behind its back
      // would leave a resolved-looking caller with no stream.
      setState('failed');
      // Giving up is as final as stopping, so mark it the same way: an in-flight
      // startCamera() from this attach can still resolve afterwards, and without
      // a new generation its callback reads as current and drives another
      // failure cycle - a second error shown for a stream already given up on,
      // and another stopCamera() for a session already closed.
      attachGeneration += 1;
      void env.bridge.stopCamera(cameraId).catch(() => {});
      settleStartup(message);
      return;
    }
    const delay = reconnectDelaysMs[attempt];
    const willReconnect = delay !== undefined;
    attempt += 1;
    onRuntimeError({ message, willReconnect, attempt });
    if (!willReconnect) {
      setState('failed');
      // Same reason as the startup branch above: the budget is spent, so nothing
      // from this attach may speak again.
      attachGeneration += 1;
      void env.bridge.stopCamera(cameraId).catch(() => {});
      return;
    }
    setState('reconnecting');
    void env.bridge.stopCamera(cameraId).catch(() => {});
    reconnectTimer = env.setTimeout(() => {
      reconnectTimer = null;
      // Both guards matter: `stopped` covers an explicit stop, the generation
      // check covers a newer attach having already replaced this one.
      if (stopped || generation !== attachGeneration) return;
      attach();
    }, delay);
  };

  const drain = () => {
    if (!sourceBuffer || sourceBuffer.updating || !pending.length) return;
    if (!mediaSource || mediaSource.readyState !== 'open') return;

    // Evicting has to happen between appends, never during one.
    const buffered = sourceBuffer.buffered;
    if (buffered.length) {
      const keepFrom = video.currentTime - MAX_BACK_BUFFER_S;
      if (keepFrom > buffered.start(0) + 1) {
        try {
          sourceBuffer.remove(buffered.start(0), keepFrom);
          return;
        } catch {
          // A removal that the buffer will not accept is not worth failing the
          // stream over; the next pass tries again.
        }
      }
    }

    const chunk = pending.shift();
    if (!chunk) return;
    pendingBytes -= chunk.bytes.byteLength;
    try {
      // IPC may type the backing storage as ArrayBufferLike. Copy it into a
      // renderer-owned ArrayBuffer, which is the exact BufferSource MSE accepts.
      const owned = new Uint8Array(chunk.bytes.byteLength);
      owned.set(chunk.bytes);
      sourceBuffer.appendBuffer(owned.buffer);
    } catch (error) {
      failSession(error instanceof Error ? error.message : 'Không ghép được dữ liệu video.');
    }
  };

  /** Over either limit the backlog can no longer be appended in order, and an
   * fMP4 fragment cannot be skipped without leaving the decoder mid-box. Restart
   * the session so FFmpeg sends a new init segment and keyframe. */
  const overflowed = () => {
    if (pendingBytes > maxQueueBytes) return `bộ đệm video vượt ${Math.round(maxQueueBytes / 1024)} KB`;
    const oldest = pending[0];
    if (oldest && env.now() - oldest.queuedAt > maxQueueAgeMs) {
      return `dữ liệu video chờ ghép quá ${Math.round(maxQueueAgeMs / 1000)} giây`;
    }
    return null;
  };

  /** Hand the completed fragment to the recorder, stamped with the media time it
   * STARTED at — the same clock the alert path reports as `mediaTime`, so a clip
   * can be cut around an event using the number that event already carries.
   *
   * A fragment is only known to be complete when the next one begins, so the
   * recorder lags reality by at most one fragment — one keyframe interval,
   * around a second. That is the right way round for evidence: a clip is asked
   * for the seconds BEFORE an alert, and those are all already in. */
  const flushClipFragment = () => {
    if (!clipRecorder || !clipChunks.length) return;
    const bytes = clipChunks.length === 1 ? clipChunks[0] : concat(clipChunks);
    clipChunks = [];
    clipRecorder.push({ bytes, timestampMs: clipFragmentStartedMs, keyframe: startsFragment(bytes) });
  };

  const recordForClip = (bytes: Uint8Array<ArrayBuffer>) => {
    if (!clipRecorder) return;
    if (startsFragment(bytes)) {
      flushClipFragment();
      clipFragmentStartedMs = Math.round(video.currentTime * 1000);
    }
    clipChunks.push(bytes);
  };

  const enqueue = (bytes: Uint8Array<ArrayBuffer>) => {
    recordForClip(bytes);
    pending.push({ bytes, queuedAt: env.now() });
    pendingBytes += bytes.byteLength;
    drain();
    const overflow = overflowed();
    if (overflow) {
      failSession(`Máy không theo kịp luồng camera (${overflow}); đang kết nối lại từ đầu khung khóa.`);
    }
  };

  const openBuffer = (codec: string) => {
    if (!mediaSource) return;
    const mime = `video/mp4; codecs="${codec}"`;
    if (!env.isTypeSupported(mime)) {
      failSession(`Máy không giải mã được luồng ${codec}. Bật "chuyển mã" cho camera này.`);
      return;
    }
    let opened: SourceBufferLike;
    try {
      opened = mediaSource.addSourceBuffer(mime);
    } catch (error) {
      failSession(error instanceof Error ? error.message : 'Không mở được bộ đệm video.');
      return;
    }
    sourceBuffer = opened;
    opened.mode = 'segments';
    const generation = attachGeneration;
    opened.addEventListener('updateend', () => {
      if (generation !== attachGeneration) return;
      drain();
    });
    opened.addEventListener('error', () => {
      if (generation !== attachGeneration) return;
      failSession('Bộ đệm video báo lỗi.');
    });
    // Everything buffered while waiting for the codec goes in first, in order.
    const carried = header;
    header = [];
    // The same bytes are the clip's init segment. A clip without it is a file
    // nobody can open, and the recorder drops its fragments if this ever
    // describes a different stream.
    clipRecorder?.setInitSegment(carried.length === 1 ? carried[0] : concat(carried));
    pending = [...carried.map((bytes) => ({ bytes, queuedAt: env.now() })), ...pending];
    pendingBytes = pending.reduce((total, item) => total + item.bytes.byteLength, 0);
    drain();
  };

  function attach() {
    if (stopped) return;
    attachGeneration += 1;
    const generation = attachGeneration;
    const created = env.createMediaSource();
    mediaSource = created.mediaSource;
    revokeUrl = created.revoke;

    const current = () => !stopped && generation === attachGeneration;

    created.mediaSource.addEventListener('sourceopen', () => {
      if (!current()) return;
      unsubscribers.push(env.bridge.onCameraData((message) => {
        if (!current() || message.id !== cameraId) return;
        // A session id we did not ask for belongs to a stream already replaced.
        if (sessionId !== null && message.sessionId !== sessionId) return;
        const bytes = new Uint8Array(message.chunk);
        if (!sourceBuffer) {
          header.push(bytes);
          // avcC lives in the moov box, which FFmpeg emits first; scanning the
          // accumulated header rather than one chunk covers it arriving split.
          const combined = header.length === 1 ? header[0] : concat(header);
          const codec = readCodec(combined);
          if (codec) openBuffer(codec);
          return;
        }
        enqueue(bytes);
      }));

      unsubscribers.push(env.bridge.onCameraError((message) => {
        if (!current() || message.id !== cameraId) return;
        if (sessionId !== null && message.sessionId !== sessionId) return;
        failSession(message.message);
      }));

      void env.bridge.startCamera(cameraId).then((result) => {
        if (!current()) return;
        if (!result.ok) {
          failSession(result.error || 'Không mở được camera.');
          return;
        }
        sessionId = result.sessionId ?? null;
      }).catch((error: unknown) => {
        if (!current()) return;
        failSession(error instanceof Error ? error.message : 'Không mở được camera.');
      });
    }, { once: true });

    const onLoadedData = () => {
      if (!current()) return;
      video.removeEventListener('loadeddata', onLoadedData);
      clearTimer(startupTimer);
      startupTimer = null;
      setState('playing');
      // A reconnect that produced frames again clears the retry budget, so a
      // camera that blips once an hour is not one blip from being given up on.
      attempt = 0;
      settleStartup(null);
    };
    video.addEventListener('loadeddata', onLoadedData);
    video.srcObject = null;
    video.src = created.url;

    // Armed for reconnects too, not just the first attach: a reconnect that
    // never produces a frame would otherwise sit in `reconnecting` forever
    // instead of spending an attempt and eventually giving up.
    startupTimer = env.setTimeout(() => {
      startupTimer = null;
      if (!current()) return;
      failSession('Camera không trả về hình sau khi kết nối. Kiểm tra địa chỉ RTSP và mật khẩu.');
    }, startupTimeoutMs);
  }

  attach();

  return {
    stop: async () => {
      stopped = true;
      // Bump the generation so any in-flight callback from this attach, and any
      // scheduled reconnect, sees itself as stale and does nothing.
      attachGeneration += 1;
      clearTimer(reconnectTimer);
      reconnectTimer = null;
      // Cleared here rather than left to settleStartup(), which returns at its
      // first guard once startup has settled. A reconnect arms a fresh
      // startup timer, so stopping mid-reconnect used to leave that timer
      // pending: harmless, because its generation check makes it a no-op, but
      // it holds the whole stream closure alive until it fires.
      clearTimer(startupTimer);
      startupTimer = null;
      detach();
      // Stopping the camera is the operator saying they are done watching it;
      // holding its last seconds in memory afterwards serves nobody.
      clipRecorder?.clear();
      setState('stopped');
      // Startup callers must not be left waiting on a promise that can no
      // longer settle any other way.
      settleStartup('Đã dừng camera trước khi có hình.');
      await env.bridge.stopCamera(cameraId).catch(() => {});
    },
    state: () => state,
    queuedBytes: () => pendingBytes,
    reconnectAttempts: () => attempt,
  };
}

export function concat(parts: readonly Uint8Array<ArrayBuffer>[]) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged;
}

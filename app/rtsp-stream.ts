import { createFmp4FragmentAssembler } from './fmp4-fragments.ts';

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
  const clipAssembler = clipRecorder ? createFmp4FragmentAssembler() : null;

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
    // clip it landed in. The next attach also needs to collect a fresh init
    // segment before it can prove fragment boundaries again.
    clipAssembler?.reset();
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
      sourceBuffer.appendBuffer(appendableBuffer(chunk.bytes));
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

  /** Feed arbitrary IPC bytes to the incremental fMP4 parser. Unlike the old
   * `bytes[4..7] === moof` check, this survives a moof header split across reads
   * and a read containing the end of one fragment plus the start of the next.
   * It also waits until the first moof before freezing the init segment, so an
   * avcC found before the moov box has fully arrived cannot create a truncated
   * clip header. */
  const recordForClip = (bytes: Uint8Array<ArrayBuffer>) => {
    if (!clipRecorder || !clipAssembler) return;
    const assembled = clipAssembler.push(bytes, Math.round(video.currentTime * 1000));
    if (assembled.initSegment?.byteLength) clipRecorder.setInitSegment(assembled.initSegment);
    for (const fragment of assembled.fragments) clipRecorder.push(fragment);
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
    // The codec can be discovered before the moov box has completely arrived.
    // Hand all carried bytes to the incremental recorder and let it decide where
    // the init segment really ends instead of declaring the current chunk an init
    // segment by fiat.
    if (carried.length) recordForClip(carried.length === 1 ? carried[0] : concat(carried));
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
        // The one copy per chunk: a renderer-owned buffer of exactly these bytes,
        // so a later change to the sender's array cannot reach the queue, and
        // appendableBuffer() can append it without copying again.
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
    // Removed on detach too: an attach that failed before its first frame left
    // its listener on the shared video element, one more per failed reconnect.
    unsubscribers.push(() => video.removeEventListener('loadeddata', onLoadedData));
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

/**
 * The ArrayBuffer to hand to `SourceBuffer.appendBuffer()` for one chunk.
 *
 * Every chunk is already copied out of the IPC message when it arrives (see
 * `onCameraData` above), so it normally owns exactly its own ArrayBuffer, and a
 * second copy here only doubled the renderer's work per fragment. MSE copies the
 * bytes on append and never detaches the buffer, so the clip recorder can keep
 * the same chunk. Anything else - a view at an offset or shorter than its buffer
 * (pooled Node Buffers, a subarray), or shared memory - is copied, because
 * appending `.buffer` would hand MSE bytes that are not this chunk.
 */
export function appendableBuffer(bytes: Uint8Array): ArrayBuffer {
  const { buffer } = bytes;
  if (buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === buffer.byteLength) {
    return buffer;
  }
  const owned = new Uint8Array(bytes.byteLength);
  owned.set(bytes);
  return owned.buffer;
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

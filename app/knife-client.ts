'use client';

/**
 * The page's side of the knife worker.
 *
 * Owns the worker's lifetime, the single-flight rule, and the decision to
 * believe or discard what comes back. It decodes with `decodeDetections()` —
 * the same function the WebGPU models use — so there is one decoder in the
 * system and the worker cannot drift away from production behaviour.
 *
 * Nothing in here can take the main pipeline down. Every failure path ends in
 * the knife detector reporting itself unavailable while person, phone and
 * posture carry on.
 */

import { decodeDetections, type Detection, type ManifestEntry } from './vision';
import type { KnifeWorkerRequest, KnifeWorkerResponse } from './knife-protocol';
import {
  judgeKnifeResult,
  planKnifeFrame,
  planKnifeRestart,
  type KnifeWorkerStatus,
} from './knife-worker-policy';

type AcceptedResult = Readonly<{
  detections: Detection[];
  captureTimeMs: number;
  frameId: number;
  generation: number;
}>;

export type KnifeDiagnostics = Readonly<{
  status: KnifeWorkerStatus;
  backend: 'wasm' | null;
  /** Results accepted and decoded. */
  inferences: number;
  /** Frames not sent because a run was still out. */
  droppedBusy: number;
  /** Results thrown away as stale, by reason. */
  staleGeneration: number;
  staleFrame: number;
  errors: number;
  restarts: number;
  lastLatencyMs: number | null;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  lastInferenceAtMs: number | null;
  lastError: string | null;
}>;

const LATENCY_WINDOW = 40;

export class KnifeWorkerClient {
  private worker: Worker | null = null;
  private status: KnifeWorkerStatus = 'unavailable';
  private backend: 'wasm' | null = null;
  private inFlight = false;
  private lastSentAtMs = 0;
  private accepted: AcceptedResult | null = null;
  private latencies: number[] = [];
  private restarts = 0;
  private lastFailureAtMs = 0;
  private counters = {
    inferences: 0, droppedBusy: 0, staleGeneration: 0, staleFrame: 0, errors: 0,
  };
  private lastError: string | null = null;
  private lastLatencyMs: number | null = null;
  private lastInferenceAtMs: number | null = null;

  constructor(
    private readonly spec: ManifestEntry,
    /** Current run id. Read on every message so a result that arrives after a
     * restart is judged against the run that is live now, not the one that
     * sent it. */
    private readonly currentGeneration: () => number,
    private readonly nowMs: () => number,
  ) {}

  /** Spawn the worker and start loading. Safe to call when already running. */
  start(): void {
    if (this.worker) return;
    try {
      this.worker = new Worker(new URL('./knife-worker.ts', import.meta.url), {
        type: 'module',
        name: 'visionai-knife',
      });
    } catch (reason) {
      // A bundler or browser that cannot give us a module worker is not a
      // reason to lose the camera: the detector simply stays unavailable.
      this.status = 'failed';
      this.lastError = reason instanceof Error ? reason.message : String(reason);
      this.counters.errors += 1;
      return;
    }
    this.status = 'loading';
    this.worker.addEventListener('message', this.onMessage);
    this.worker.addEventListener('error', this.onWorkerError);
    this.post({
      type: 'init',
      modelUrl: this.spec.url,
      sha256: this.spec.sha256 ?? '',
      inputSize: this.spec.inputSize,
    });
  }

  private post(request: KnifeWorkerRequest, transfer: Transferable[] = []) {
    this.worker?.postMessage(request, transfer);
  }

  private onMessage = (event: MessageEvent<KnifeWorkerResponse>) => {
    const message = event.data;
    if (message.type === 'ready') {
      this.status = 'ready';
      this.backend = message.backend;
      return;
    }
    if (message.type === 'error') {
      this.counters.errors += 1;
      this.lastError = message.message;
      if (message.phase === 'frame') {
        // One bad frame is not a broken worker. Free the slot and carry on.
        this.inFlight = false;
        return;
      }
      this.handleFatal();
      return;
    }
    // result
    this.inFlight = false;
    const verdict = judgeKnifeResult({
      resultGeneration: message.generation,
      currentGeneration: this.currentGeneration(),
      resultCaptureTimeMs: message.captureTime,
      nowMs: this.nowMs(),
    });
    if (verdict === 'stale-generation') { this.counters.staleGeneration += 1; return; }
    if (verdict === 'stale-frame') { this.counters.staleFrame += 1; return; }

    this.latencies.push(message.latencyMs);
    if (this.latencies.length > LATENCY_WINDOW) this.latencies.shift();
    this.lastLatencyMs = message.latencyMs;
    this.lastInferenceAtMs = message.captureTime;
    this.counters.inferences += 1;
    this.accepted = {
      // The production decoder. A knife-specific one here is how the worker
      // would quietly stop agreeing with the rest of the system.
      detections: decodeDetections({
        data: message.data,
        dims: message.dims,
        scale: message.scale,
        padX: message.padX,
        padY: message.padY,
        sourceWidth: message.sourceWidth,
        sourceHeight: message.sourceHeight,
      }, this.spec, 'knife'),
      captureTimeMs: message.captureTime,
      frameId: message.frameId,
      generation: message.generation,
    };
  };

  private onWorkerError = (event: ErrorEvent) => {
    this.counters.errors += 1;
    this.lastError = event.message || 'Worker dao lỗi.';
    this.handleFatal();
  };

  /** A worker that died. Restart a bounded number of times, then stop and stay
   * stopped — the camera and the other detectors never depended on it. */
  private handleFatal() {
    this.inFlight = false;
    this.teardownWorker();
    const decision = planKnifeRestart({
      restarts: this.restarts,
      nowMs: this.nowMs(),
      lastFailureAtMs: this.lastFailureAtMs,
    });
    this.lastFailureAtMs = this.nowMs();
    if (decision !== 'restart') {
      this.status = 'failed';
      return;
    }
    this.restarts += 1;
    this.status = 'loading';
    this.start();
  }

  private teardownWorker() {
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    worker.removeEventListener('message', this.onMessage);
    worker.removeEventListener('error', this.onWorkerError);
    worker.terminate();
  }

  /**
   * Offer the current frame. Returns without doing anything if a run is still
   * out or the interval has not elapsed — dropping the frame is deliberate, the
   * newest one always wins.
   *
   * Never throws and never blocks: `createImageBitmap` is awaited off the
   * caller's path so the detection loop is not held up by the knife detector.
   */
  offer(
    source: CanvasImageSource,
    frame: Readonly<{
      generation: number; frameId: number; mediaTime: number; captureTime: number;
      sourceWidth: number; sourceHeight: number;
    }>,
  ): void {
    const decision = planKnifeFrame({
      status: this.status,
      inFlight: this.inFlight,
      nowMs: this.nowMs(),
      lastSentAtMs: this.lastSentAtMs,
    });
    if (decision === 'busy') { this.counters.droppedBusy += 1; return; }
    if (decision !== 'send') return;

    // Claim the slot before the await, or two frames can pass the check while
    // the first bitmap is still being created.
    this.inFlight = true;
    this.lastSentAtMs = this.nowMs();
    void createImageBitmap(source)
      .then((bitmap) => {
        if (!this.worker || frame.generation !== this.currentGeneration()) {
          bitmap.close();
          this.inFlight = false;
          return;
        }
        this.post({ type: 'frame', ...frame, bitmap }, [bitmap]);
      })
      .catch((reason) => {
        this.inFlight = false;
        this.counters.errors += 1;
        this.lastError = reason instanceof Error ? reason.message : String(reason);
      });
  }

  /** Detections for the frame being scored now, or null when the worker has not
   * produced one recently enough to describe it. Null is not "no knife": the
   * caller must report it as "not assessed". */
  freshDetections(nowMs: number, generation: number): Detection[] | null {
    return this.freshResult(nowMs, generation)?.detections ?? null;
  }

  /** The same answer as `freshDetections`, with the frame it describes. The
   * detection loop reads it every ~90ms while the worker answers every ~800ms,
   * so the frame id is how a caller tells a new scan from the same scan read
   * again — rules that count scans must not count one scan several times. */
  freshResult(nowMs: number, generation: number): AcceptedResult | null {
    const accepted = this.accepted;
    if (!accepted) return null;
    const verdict = judgeKnifeResult({
      resultGeneration: accepted.generation,
      currentGeneration: generation,
      resultCaptureTimeMs: accepted.captureTimeMs,
      nowMs,
    });
    if (verdict !== 'accept') return null;
    return accepted;
  }

  statusNow(): KnifeWorkerStatus { return this.status; }

  diagnostics(): KnifeDiagnostics {
    const sorted = [...this.latencies].sort((left, right) => left - right);
    const at = (q: number) => sorted.length
      ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))])
      : null;
    return {
      status: this.status,
      backend: this.backend,
      inferences: this.counters.inferences,
      droppedBusy: this.counters.droppedBusy,
      staleGeneration: this.counters.staleGeneration,
      staleFrame: this.counters.staleFrame,
      errors: this.counters.errors,
      restarts: this.restarts,
      lastLatencyMs: this.lastLatencyMs === null ? null : Math.round(this.lastLatencyMs),
      p50LatencyMs: at(0.5),
      p95LatencyMs: at(0.95),
      lastInferenceAtMs: this.lastInferenceAtMs,
      lastError: this.lastError,
    };
  }

  /** Stop sampling and release the worker. The accepted result is dropped too:
   * a restarted camera must never be handed a knife box from the last run. */
  stop(): void {
    if (this.worker) this.post({ type: 'stop' });
    this.teardownWorker();
    this.status = 'unavailable';
    this.inFlight = false;
    this.accepted = null;
    this.lastSentAtMs = 0;
  }
}

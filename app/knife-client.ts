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

import { maxClassScore, type Detection, type ManifestEntry } from './vision.ts';
import type { KnifeEnsembleExperiment, KnifeWorkerRequest, KnifeWorkerResponse } from './knife-protocol.ts';
import { decodeScan, knifeRegionBudget, type ScanRegion } from './knife-regions.ts';
import {
  judgeKnifeResult,
  planKnifeFrame,
  planKnifeRestart,
  KNIFE_RESTART_COOLDOWN_MS,
  type KnifeWorkerStatus,
} from './knife-worker-policy.ts';

type AcceptedResult = Readonly<{
  /** Frame coordinates, merged across regions, at or above the model threshold. */
  detections: Detection[];
  /** Highest knife score anywhere in the scan, including below threshold. */
  maxScore: number;
  /** Model runs this scan made: the full frame, or one per person crop. */
  regions: number;
  captureTimeMs: number;
  frameId: number;
  generation: number;
}>;

export type KnifeDiagnostics = Readonly<{
  status: KnifeWorkerStatus;
  backend: 'wasm' | 'webgpu' | null;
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
  /** Median time of one region's combined model work (diagnostic). */
  p50RunMs: number | null;
  /** Observed tail cost used to keep the next scan inside its ROI budget. */
  p95RunMs: number | null;
  lastRegions: number;
  lastInferenceAtMs: number | null;
  lastError: string | null;
}>;

const LATENCY_WINDOW = 40;

/** What the client talks to: a Worker, or on iPhone/iPad the in-page host
 * (app/knife-inpage.ts) that answers the same protocol. */
export type KnifeTransport = Readonly<{
  postMessage(request: KnifeWorkerRequest, transfer: Transferable[]): void;
  addEventListener(type: 'message' | 'error', listener: EventListener): void;
  removeEventListener(type: 'message' | 'error', listener: EventListener): void;
  terminate(): void;
}>;

export type KnifeClientOptions = Readonly<{
  /** Host other than the dedicated worker. */
  transport?: () => KnifeTransport;
  /** Spacing between scans; the worker's default otherwise. */
  minIntervalMs?: number;
  /** Cap on person crops per scan. */
  maxRegions?: number;
}>;

export class KnifeWorkerClient {
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private worker: KnifeTransport | null = null;
  private status: KnifeWorkerStatus = 'unavailable';
  private backend: 'wasm' | 'webgpu' | null = null;
  private inFlight = false;
  private lastSentAtMs = 0;
  private accepted: AcceptedResult | null = null;
  private latencies: number[] = [];
  private runLatencies: number[] = [];
  private scansSent = 0;
  private lastRegions = 0;
  private restarts = 0;
  private lastFailureAtMs = 0;
  private counters = {
    inferences: 0, droppedBusy: 0, staleGeneration: 0, staleFrame: 0, errors: 0,
  };
  private lastError: string | null = null;
  private lastLatencyMs: number | null = null;
  private lastInferenceAtMs: number | null = null;
  private readonly spec: ManifestEntry;
  private readonly currentGeneration: () => number;
  private readonly nowMs: () => number;
  private readonly ensemble?: KnifeEnsembleExperiment;
  private readonly options: KnifeClientOptions;

  constructor(
    spec: ManifestEntry,
    /** Current run id. Read on every message so a result that arrives after a
     * restart is judged against the run that is live now, not the one that
     * sent it. */
    currentGeneration: () => number,
    nowMs: () => number,
    ensemble?: KnifeEnsembleExperiment,
    options: KnifeClientOptions = {},
  ) {
    this.spec = spec;
    this.currentGeneration = currentGeneration;
    this.nowMs = nowMs;
    this.ensemble = ensemble;
    this.options = options;
  }

  /** Spawn the worker and start loading. Safe to call when already running. */
  start(): void {
    if (this.worker) return;
    try {
      if (this.ensemble && this.spec.classes.length !== 1) throw new Error('Knife ensemble requires a one-class model');
      this.worker = this.options.transport
        ? this.options.transport()
        : this.ensemble
        ? new Worker(new URL('./knife-webgpu-worker.ts', import.meta.url), {
          type: 'module', name: 'visionai-knife',
        })
        : new Worker(new URL('./knife-worker.ts', import.meta.url), {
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
    this.worker.addEventListener('message', this.onMessage as EventListener);
    this.worker.addEventListener('error', this.onWorkerError as EventListener);
    this.armWatchdog(300_000, 'Tải bộ dò dao quá thời gian.');
    this.post({
      type: 'init',
      modelUrl: this.spec.url,
      sha256: this.spec.sha256 ?? '',
      inputSize: this.spec.inputSize,
      ...(this.ensemble ? { ensemble: this.ensemble } : {}),
    });
  }

  private post(request: KnifeWorkerRequest, transfer: Transferable[] = []) {
    this.worker?.postMessage(request, transfer);
  }

  private clearWatchdog() {
    if (this.watchdog !== null) clearTimeout(this.watchdog);
    this.watchdog = null;
  }

  private armWatchdog(delay: number, message: string) {
    this.clearWatchdog();
    this.watchdog = setTimeout(() => {
      this.watchdog = null;
      this.counters.errors++;
      this.lastError = message;
      this.handleFatal();
    }, delay);
  }

  private onMessage = (event: MessageEvent<KnifeWorkerResponse>) => {
    const message = event.data;
    if (message.type === 'ready') {
      this.clearWatchdog();
      this.status = 'ready';
      this.backend = message.backend;
      return;
    }
    if (message.type === 'error') {
      this.clearWatchdog();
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
    this.clearWatchdog();
    this.inFlight = false;
    const verdict = judgeKnifeResult({
      resultGeneration: message.generation,
      currentGeneration: this.currentGeneration(),
      resultCaptureTimeMs: message.captureTime,
      nowMs: this.nowMs(),
    });
    if (verdict === 'stale-generation') { this.counters.staleGeneration += 1; return; }
    const regionCount = message.regionCount !== undefined && Number.isSafeInteger(message.regionCount)
      && message.regionCount > 0 && message.regionCount <= message.outputs.length
      ? message.regionCount : message.outputs.length;
    // A late scan is unusable scene evidence, but still measures this worker's
    // cost. Learn that cost before rejecting its boxes: otherwise an initial
    // two-region scan above the freshness limit keeps the default budget of two
    // forever, even when one region would finish in time.
    if (regionCount && Number.isFinite(message.latencyMs) && message.latencyMs > 0) {
      this.runLatencies.push(message.latencyMs / regionCount);
      if (this.runLatencies.length > LATENCY_WINDOW) this.runLatencies.shift();
    }
    if (verdict === 'stale-frame') { this.counters.staleFrame += 1; return; }

    this.latencies.push(message.latencyMs);
    if (this.latencies.length > LATENCY_WINDOW) this.latencies.shift();
    this.lastRegions = regionCount;
    this.lastLatencyMs = message.latencyMs;
    this.lastInferenceAtMs = message.captureTime;
    this.counters.inferences += 1;
    this.accepted = {
      detections: decodeScan(message.outputs, this.spec, message.frameWidth / Math.max(1, message.sourceWidth)),
      maxScore: message.outputs.reduce(
        (best, output) => Math.max(best, maxClassScore(output, this.spec.classes.length)), 0,
      ),
      regions: regionCount,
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
    this.accepted = null;
    this.teardownWorker();
    const decision = planKnifeRestart({
      restarts: this.restarts,
      nowMs: this.nowMs(),
      lastFailureAtMs: this.lastFailureAtMs,
    });
    this.lastFailureAtMs = this.nowMs();
    if (decision === 'give-up') {
      this.status = 'failed';
      return;
    }
    if (decision === 'cooldown') {
      this.status = 'loading';
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (this.status !== 'loading') return;
        this.restarts++;
        this.start();
      }, KNIFE_RESTART_COOLDOWN_MS);
      return;
    }
    this.restarts += 1;
    this.status = 'loading';
    this.start();
  }

  private teardownWorker() {
    this.clearWatchdog();
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    worker.removeEventListener('message', this.onMessage as EventListener);
    worker.removeEventListener('error', this.onWorkerError as EventListener);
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
  /** Whether `offer()` would send a frame now. Lets the caller skip preparing
   * full-resolution pixels for a frame that would be dropped anyway. */
  readyForFrame(): boolean {
    return planKnifeFrame({
      status: this.status,
      inFlight: this.inFlight,
      nowMs: this.nowMs(),
      lastSentAtMs: this.lastSentAtMs,
      minIntervalMs: this.options.minIntervalMs,
    }) === 'send';
  }

  /** How many regions the next scan may hold on this machine. */
  regionBudget(): number {
    if (this.ensemble) return 1;
    // A median of445ms permits two regions even when the tail is480ms,
    // repeatedly overshooting the900ms scan target. Budget for observed tail
    // work; expired detections are still rejected by the unchanged age guard.
    const budget = knifeRegionBudget(percentile(this.runLatencies,0.95));
    return this.options.maxRegions ? Math.min(budget, this.options.maxRegions) : budget;
  }

  /** Scans sent this run; rotates person crops when there are more people than
   * regions. */
  scanCount(): number { return this.scansSent; }

  offer(
    source: CanvasImageSource,
    frame: Readonly<{
      generation: number; frameId: number; mediaTime: number; captureTime: number;
      /** Size of `source`. */
      sourceWidth: number; sourceHeight: number;
      /** Size of the dashboard frame the results are reported in. */
      frameWidth: number; frameHeight: number;
    }>,
    regions: readonly ScanRegion[] = [{ x: 0, y: 0, width: frame.sourceWidth, height: frame.sourceHeight }],
  ): void {
    const decision = planKnifeFrame({
      status: this.status,
      inFlight: this.inFlight,
      nowMs: this.nowMs(),
      lastSentAtMs: this.lastSentAtMs,
      minIntervalMs: this.options.minIntervalMs,
    });
    if (decision === 'busy') { this.counters.droppedBusy += 1; return; }
    if (decision !== 'send') return;

    // Claim the slot before the await, or two frames can pass the check while
    // the first bitmap is still being created.
    this.inFlight = true;
    const owner = this.worker;
    this.lastSentAtMs = this.nowMs();
    this.scansSent += 1;
    // The in-page iOS transport can spend 15 s waiting for the shared runtime
    // before inference starts. Allow that plus execution; freshness still
    // rejects evidence older than 1.5 s independently of this liveness timer.
    this.armWatchdog(30_000, 'Bộ dò dao không trả lời khung hình đúng hạn.');
    void createImageBitmap(source)
      .then((bitmap) => {
        if (!owner || this.worker !== owner || frame.generation !== this.currentGeneration()) {
          bitmap.close();
          if (this.worker === owner) { this.inFlight = false; this.clearWatchdog(); }
          return;
        }
        this.post({ type: 'frame', ...frame, regions, bitmap }, [bitmap]);
      })
      .catch((reason) => {
        if (this.worker !== owner) return;
        this.clearWatchdog();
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
    const runMedian = median(this.runLatencies);
    const runTail = percentile(this.runLatencies,0.95);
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
      p50RunMs: runMedian === null ? null : Math.round(runMedian),
      p95RunMs: runTail === null ? null : Math.round(runTail),
      lastRegions: this.lastRegions,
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
    this.scansSent = 0;
  }
}

function median(values: readonly number[]): number | null {
  return percentile(values,0.5);
}

function percentile(values: readonly number[],q:number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length-1,Math.floor(sorted.length*q))];
}

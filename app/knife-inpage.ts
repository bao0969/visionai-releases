/**
 * The knife detector on iPhone/iPad, inside the page's own ONNX Runtime.
 *
 * On PCs the knife model gets a worker with its own runtime (app/knife-worker.ts).
 * iOS WebKit refuses a second runtime's 4 GB shared memory (app/apple-mobile.ts),
 * so there it was simply off. Here it joins the runtime already scoring people
 * and phones: no new WebAssembly memory, every create and run taken under the
 * same runtime lock, and the WASM provider only, never WebGPU (the knife model
 * on the page's WebGPU provider once corrupted the shared heap; see
 * app/knife-worker.ts).
 *
 * It answers KnifeWorkerClient exactly as the worker does, through the same
 * message protocol, so every rule about freshness, budgets and failure that the
 * client applies to the worker applies here unchanged. A failure here leaves the
 * knife row "not assessed" and nothing else.
 */
import type { KnifeWorkerRequest, KnifeWorkerResponse } from './knife-protocol';
import { knifeInputContext, scoreKnifeRegions, verifiedKnifeModelBytes, type KnifeCanvasContext } from './knife-runner';
import { lockedRun, type OrtLock } from './ort-lock';

type OrtModule = typeof import('onnxruntime-web/webgpu');
type Session = Awaited<ReturnType<OrtModule['InferenceSession']['create']>>;

/** The CPU run blocks the page while it lasts, so scans are spaced further
 * apart than the worker's 700 ms. */
export const IN_PAGE_KNIFE_INTERVAL_MS = 1_500;
/** One crop per scan, for the same reason. */
export const IN_PAGE_KNIFE_MAX_REGIONS = 1;
const LOCK_WAIT_MS = 15_000;

export class InPageKnifeTransport {
  private readonly events = new EventTarget();
  private session: Session | null = null;
  private context: KnifeCanvasContext | null = null;
  private inputSize = 0;
  private terminated = false;

  constructor(private readonly ort: OrtModule, private readonly lock: OrtLock) {}

  addEventListener(type: 'message' | 'error', listener: EventListener): void {
    this.events.addEventListener(type, listener);
  }

  removeEventListener(type: 'message' | 'error', listener: EventListener): void {
    this.events.removeEventListener(type, listener);
  }

  postMessage(request: KnifeWorkerRequest): void {
    if (this.terminated) {
      if (request.type === 'frame') request.bitmap.close();
      return;
    }
    if (request.type === 'init') void this.init(request);
    else if (request.type === 'frame') void this.frame(request);
  }

  terminate(): void {
    this.terminated = true;
    const session = this.session;
    this.session = null;
    this.context = null;
    if (session) this.release(session);
  }

  private emit(message: KnifeWorkerResponse) {
    if (!this.terminated) this.events.dispatchEvent(new MessageEvent('message', { data: message }));
  }

  private locked<T>(task: () => Promise<T>): Promise<T> {
    return lockedRun(this.lock, task, undefined, {
      withinMs: LOCK_WAIT_MS,
      onTimeout: () => new Error('Bộ suy luận đang bận quá lâu; bỏ qua lượt quét dao này.'),
    });
  }

  private release(session: Session) {
    void this.locked(() => session.release()).catch(() => undefined);
  }

  private async init(request: Extract<KnifeWorkerRequest, { type: 'init' }>) {
    try {
      const bytes = await verifiedKnifeModelBytes(request.modelUrl, request.sha256);
      const session = await this.locked(() => this.ort.InferenceSession.create(bytes, {
        graphOptimizationLevel: 'all',
        executionProviders: ['wasm'],
      }));
      if (this.terminated) {
        this.release(session);
        return;
      }
      const context = knifeInputContext(request.inputSize);
      if (!context) throw new Error('Không tạo được vùng vẽ 2D cho model dao.');
      this.session = session;
      this.context = context;
      this.inputSize = request.inputSize;
      this.emit({ type: 'ready', backend: 'wasm', modelBytes: bytes.length });
    } catch (reason) {
      this.emit({ type: 'error', phase: 'init', message: reason instanceof Error ? reason.message : String(reason) });
    }
  }

  private async frame(request: Extract<KnifeWorkerRequest, { type: 'frame' }>) {
    const { bitmap } = request;
    try {
      const session = this.session;
      const context = this.context;
      if (!session || !context) throw new Error('Model dao chưa sẵn sàng.');
      const startedAt = performance.now();
      const outputs = await scoreKnifeRegions(
        session,
        (input, size) => new this.ort.Tensor('float32', input, [1, 3, size, size]),
        context,
        this.inputSize,
        bitmap,
        request.regions,
        (run) => this.locked(run),
      );
      this.emit({
        type: 'result',
        generation: request.generation,
        frameId: request.frameId,
        mediaTime: request.mediaTime,
        captureTime: request.captureTime,
        latencyMs: performance.now() - startedAt,
        outputs,
        sourceWidth: request.sourceWidth,
        sourceHeight: request.sourceHeight,
        frameWidth: request.frameWidth,
        frameHeight: request.frameHeight,
      });
    } catch (reason) {
      this.emit({
        type: 'error',
        phase: 'frame',
        generation: request.generation,
        frameId: request.frameId,
        message: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      bitmap.close();
    }
  }
}

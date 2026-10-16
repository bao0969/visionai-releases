/// <reference lib="webworker" />

/** Opt-in AMD one/two-model experiment. Separate ORT realm from primary COCO;
 * never imported into the primary runtime or selected by the shipped manifest. */
import * as ort from 'onnxruntime-web/webgpu';
import { fetchModelBytes, LETTERBOX_FILL, letterboxGeometry, pixelsToTensor } from './vision-base';
import type { KnifeRegionOutput, KnifeWorkerRequest, KnifeWorkerResponse } from './knife-protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;
type Session = Awaited<ReturnType<typeof ort.InferenceSession.create>>;
type Model = { session: Session; size: number; context: OffscreenCanvasRenderingContext2D; input?: Float32Array };
const models: Model[] = [];
let initialized = false;
let busy = false;
const post = (message: KnifeWorkerResponse, transfer: Transferable[] = []) => scope.postMessage(message, transfer);

async function init(request: Extract<KnifeWorkerRequest, { type: 'init' }>) {
  if (initialized || !request.ensemble || request.ensemble.adapterVendor !== 'amd') throw new Error('Explicit AMD WebGPU configuration required');
  initialized = true;
  const specs = [{ url: request.modelUrl, sha256: request.sha256, inputSize: request.inputSize },
    ...(request.ensemble.auxiliary ? [request.ensemble.auxiliary] : [])];
  for (const spec of specs) {
    if (!/^[a-f0-9]{64}$/.test(spec.sha256) || !spec.url || !Number.isSafeInteger(spec.inputSize)
      || spec.inputSize < 32 || spec.inputSize > 1280 || spec.inputSize % 32) throw new Error('Invalid ensemble model contract');
  }
  type Adapter = NonNullable<typeof ort.env.webgpu.adapter> & { info: { vendor: string } };
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(options: { powerPreference: string }): Promise<Adapter | null> } }).gpu;
  const adapter = await gpu?.requestAdapter({ powerPreference: 'low-power' });
  if (!adapter || adapter.info.vendor.toLowerCase() !== 'amd') throw new Error('Experimental ensemble requires the measured AMD adapter');
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'warning';
  ort.env.webgpu.adapter = adapter;
  let bytes = 0;
  try {
    for (const spec of specs) {
      const verified = await fetchModelBytes(spec.url, spec.sha256);
      bytes += verified.bytes.length;
      const canvas = new OffscreenCanvas(spec.inputSize, spec.inputSize);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('No ensemble canvas');
      const session = await ort.InferenceSession.create(verified.bytes, { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' });
      models.push({ session, size: spec.inputSize, context });
    }
  } catch (error) {
    await Promise.allSettled(models.splice(0).map(model => model.session.release()));
    throw error;
  }
  post({ type: 'ready', backend: 'webgpu', modelBytes: bytes });
}

async function frame(request: Extract<KnifeWorkerRequest, { type: 'frame' }>) {
  if (busy) { request.bitmap.close(); return; }
  busy = true;
  try {
    if ((models.length !== 1 && models.length !== 2) || request.regions.length !== 1) throw new Error('Experimental profile requires one or two models and one full-frame region');
    const region = request.regions[0];
    if (region.x !== 0 || region.y !== 0 || region.width !== request.sourceWidth || region.height !== request.sourceHeight) throw new Error('Ensemble ROI differs from the evaluated full-frame profile');
    const start = performance.now();
    const outputs: KnifeRegionOutput[] = [];
    for (const model of models) {
      const { scale, drawWidth, drawHeight, padX, padY } = letterboxGeometry(model.size, region.width, region.height);
      model.context.fillStyle = LETTERBOX_FILL;
      model.context.fillRect(0, 0, model.size, model.size);
      model.context.drawImage(request.bitmap, 0, 0, region.width, region.height, padX, padY, drawWidth, drawHeight);
      model.input = pixelsToTensor(model.context.getImageData(0, 0, model.size, model.size).data, model.size, model.input);
      const result = await model.session.run({ [model.session.inputNames[0]]: new ort.Tensor('float32', model.input, [1, 3, model.size, model.size]) });
      const tensor = result[model.session.outputNames[0]];
      if (tensor.type !== 'float32' || tensor.dims.length !== 3 || tensor.dims[0] !== 1
        || (tensor.dims[1] !== 5 && tensor.dims[2] !== 5)) throw new Error('Not a raw one-class knife output');
      const data = new Float32Array(tensor.data as Float32Array);
      if (data.some(value => !Number.isFinite(value))) throw new Error('Nonfinite ensemble output');
      outputs.push({ region, data, dims: [...tensor.dims], scale, padX, padY });
    }
    post({ type: 'result', generation: request.generation, frameId: request.frameId, mediaTime: request.mediaTime,
      captureTime: request.captureTime, latencyMs: performance.now() - start, regionCount: 1, outputs,
      sourceWidth: request.sourceWidth, sourceHeight: request.sourceHeight, frameWidth: request.frameWidth, frameHeight: request.frameHeight },
    outputs.map(output => output.data.buffer as ArrayBuffer));
  } catch (error) {
    post({ type: 'error', phase: 'frame', generation: request.generation, frameId: request.frameId, message: String(error) });
  } finally { busy = false; request.bitmap.close(); }
}

scope.addEventListener('message', (event: MessageEvent<KnifeWorkerRequest>) => {
  const request = event.data;
  if (request.type === 'init') void init(request).catch(error => post({ type: 'error', phase: 'init', message: String(error) }));
  else if (request.type === 'frame') void frame(request);
  else if (request.type === 'stop' && !busy) void Promise.allSettled(models.splice(0).map(model => model.session.release()));
});

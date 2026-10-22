/**
 * Loading and scoring the knife model inside the page's runtime, for iPhone/iPad
 * (app/knife-inpage.ts). It does what app/knife-worker.ts does on PCs, step for
 * step, and returns the same raw tensor per region for the page's one decoder.
 * The worker keeps its own copy so the PC path stays exactly as it was.
 */
import { LETTERBOX_FILL, letterboxGeometry, pixelsToTensor } from './vision-base';
import type { KnifeRegionOutput } from './knife-protocol';
import type { ScanRegion } from './knife-regions';

type KnifeTensor = Readonly<{ data: unknown; dims: readonly number[] }>;
export type KnifeSession = Readonly<{
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, never>): Promise<Record<string, KnifeTensor>>;
}>;
export type KnifeTensorFactory = (input: Float32Array, size: number) => unknown;
export type KnifeCanvasContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/** The manifest's hash is the only thing that says the bytes are the model the
 * rest of the system believes is loaded. A mismatch fails the load: serving a
 * different artefact under the same version would make every measurement taken
 * afterwards describe a model nobody can identify. */
export async function verifiedKnifeModelBytes(url: string, expectedSha256: string): Promise<Uint8Array> {
  const response = await fetch(url, { cache: 'force-cache', credentials: 'same-origin' });
  if (!response.ok) throw new Error(`Không tải được model dao (HTTP ${response.status}).`);
  const buffer = await response.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const actual = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (actual !== expectedSha256) {
    throw new Error('Model dao không khớp SHA-256 trong manifest. Từ chối dùng.');
  }
  return new Uint8Array(buffer);
}

/** A square 2D canvas for the model input; OffscreenCanvas where it exists. */
export function knifeInputContext(inputSize: number): KnifeCanvasContext | null {
  const canvas = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(inputSize, inputSize)
    : Object.assign(document.createElement('canvas'), { width: inputSize, height: inputSize });
  return canvas.getContext('2d', { willReadFrequently: true }) as KnifeCanvasContext | null;
}

/** One model run per region, in order. A region is letterboxed exactly as a
 * whole frame would be, so decodeDetections() maps its boxes back into region
 * pixels and the page adds the region's offset. `runOne` wraps each run, so the
 * page host can take its runtime lock around every one. */
export async function scoreKnifeRegions(
  session: KnifeSession,
  tensor: KnifeTensorFactory,
  context: KnifeCanvasContext,
  inputSize: number,
  source: CanvasImageSource,
  regions: readonly ScanRegion[],
  runOne: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
): Promise<KnifeRegionOutput[]> {
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const outputs: KnifeRegionOutput[] = [];
  let buffer: Float32Array | undefined;
  for (const region of regions) {
    const { scale, drawWidth, drawHeight, padX, padY } = letterboxGeometry(inputSize, region.width, region.height);
    context.fillStyle = LETTERBOX_FILL;
    context.fillRect(0, 0, inputSize, inputSize);
    context.drawImage(source, region.x, region.y, region.width, region.height, padX, padY, drawWidth, drawHeight);
    const input = pixelsToTensor(context.getImageData(0, 0, inputSize, inputSize).data, inputSize, buffer);
    buffer = input;
    const output = await runOne(() => session.run({ [inputName]: tensor(input, inputSize) } as Record<string, never>));
    const result = output[outputName];
    // Copied out of ORT's own buffer: the session reuses its output allocation,
    // and handing that away would detach memory the runtime still owns.
    outputs.push({
      region,
      data: new Float32Array(result.data as Float32Array),
      dims: result.dims.map(Number),
      scale,
      padX,
      padY,
    });
  }
  return outputs;
}

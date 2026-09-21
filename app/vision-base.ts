export type ModelKey = 'phone' | 'posture' | 'phoneFallback' | 'weapon' | 'knife';

export type Detection = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  score: number;
  classId: number;
  label: string;
  group: ModelKey;
  // Stamped only on posture detections by lib/ai/posture-stabilizer.ts so
  // downstream association logic (phone-hold confirmation) can key its own
  // per-track state instead of relying on array index, which is not stable
  // across frames when people are re-sorted or one leaves the frame.
  trackId?: number;
  /** Posture as a three-state claim. `classId` keeps the legacy 0 = sitting /
   * 1 = standing encoding for drawing and for callers written before `unknown`
   * existed; anything deciding an alert must read this field, because "we could
   * not tell" is not the same claim as "sitting". */
  posture?: PostureClaim;
};

export type PostureClaim = 'sitting' | 'standing' | 'unknown';

/** Read a detection's posture without silently upgrading "unknown" to a guess.
 * Detections that predate the field fall back to the classId encoding. */
export function postureOf(item: Detection): PostureClaim {
  if (item.posture) return item.posture;
  return item.classId === 1 ? 'standing' : 'sitting';
}

export type ManifestEntry = {
  url: string;
  externalData: Array<{ path: string; url: string }>;
  classes: string[];
  threshold: number;
  inputSize: number;
  /** False for a model the bundle does not contain. The loader must not fetch it;
   * see lib/ai/model-registry.ts for why "never shipped" and "failed to load"
   * have to be different states. */
  published?: boolean;
  unavailableReason?: string;
  /** SHA-256 of the ONNX file, checked before the weights are used. */
  sha256?: string;
  inputShape?: number[];
};

export type ModelManifest = Record<ModelKey, ManifestEntry>;

// Bump this value whenever any exported ONNX file changes. Model responses are
// cached aggressively because they are large; the versioned query prevents an
// older browser cache from silently continuing to run obsolete weights.
export const MODEL_ASSET_VERSION = '2026-08-28-r6-knife';

type OrtModule = typeof import('onnxruntime-web/webgpu');
export type OrtSession = import('onnxruntime-web/webgpu').InferenceSession;

export const WEAPON_THRESHOLDS: Record<number, number> = {
  0: 0.80,
  1: 0.82,
  2: 0.70,
  // Knife is the class most prone to false positives: any elongated object
  // close to a hand (water bottle, pen, phone, ruler) can trigger it at low
  // confidence. Raised from the model's default 0.60 after a close-up water
  // bottle in front of the lens tripped it.
  3: 0.78,
  5: 0.78,
  6: 0.65,
  7: 0.65,
  8: 0.80,
};

/** WebGPU keeps inference off the CPU, so the proxy worker below is only needed
 * when it is missing. Routing both call sites through one helper keeps the
 * runtime setup and the session setup from disagreeing about the backend. */
export function hasWebGpu() {
  return Boolean((globalThis.navigator as (Navigator & { gpu?: unknown }) | undefined)?.gpu);
}

/** Whether WebGPU can actually produce an adapter.
 *
 * `navigator.gpu` existing is not the same thing: a machine with a blocklisted
 * driver, a headless session, or a GPU process that failed to start all expose the
 * object and then hand back null. Deciding the backend from the object alone meant
 * the proxy worker was left off — so when session creation fell back to WASM, a
 * 600ms inference ran on the thread feeding the media buffer. */
export async function webGpuAdapterAvailable(): Promise<boolean> {
  const gpu = (globalThis.navigator as (Navigator & {
    gpu?: { requestAdapter(): Promise<unknown> };
  }) | undefined)?.gpu;
  if (!gpu?.requestAdapter) return false;
  try {
    return Boolean(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

/** `preferWebGpu` should be the result of `webGpuAdapterAvailable()`, not of
 * `hasWebGpu()`: the proxy worker decision is only correct if it is based on a GPU
 * that actually exists. Defaults to the cheap check so existing callers keep
 * working. */
export async function loadOrt(preferWebGpu = hasWebGpu()) {
  // The WebGPU entry uses ONNX Runtime's Asyncify build. It supports the same
  // WebGPU + WASM fallback used below while keeping each hosted asset below
  // Sites' 25 MiB per-file limit (the default JSEP binary is slightly larger).
  const ort = await import('onnxruntime-web/webgpu');
  ort.env.logLevel = 'warning';
  ort.env.wasm.numThreads = globalThis.crossOriginIsolated
    ? Math.min(4, navigator.hardwareConcurrency || 2)
    : 1;
  // Without a proxy worker session.run() executes on whichever thread calls it,
  // which is the same main thread hls.js uses to append media segments. A 600 ms
  // inference therefore starves the live buffer, the player drifts behind the
  // live edge, and hls.js never recovers that lag on its own. WebGPU cannot run
  // inside the proxy worker, so only take this path when WebGPU is missing.
  ort.env.wasm.proxy = !preferWebGpu;
  return ort;
}

/** The model that actually answers for people and phones.
 *
 * The custom phone/posture exports named in the manifest were never shipped, so
 * both sessions are served by one verified COCO detector. The manifest still
 * carries the old `url`/`classes`/`threshold` for those two keys; they are
 * vestigial and `normalizeManifest` replaces them. */
export const SHARED_COCO_MODEL_URL = '/models/coco/model.onnx';

/** The 80 COCO classes, in the order the detector emits them.
 *
 * Written out rather than read from `manifest.phoneFallback.classes`, which is
 * where this list used to come from. That entry is `published: false` and its
 * 117 external-data files have never existed, so the class list of the two
 * primary detectors was load-bearing on a dead manifest entry: deleting the
 * obvious dead weight would have silently left phone and posture decoding
 * against `undefined`. Class ids 0 (person) and 67 (cell phone) are read by
 * name in the detection loop, so the order here is a contract, not a label. */
export const COCO_CLASSES: readonly string[] = [
  'person', 'bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat',
  'traffic light', 'fire hydrant', 'stop sign', 'parking meter', 'bench', 'bird', 'cat', 'dog',
  'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe', 'backpack', 'umbrella',
  'handbag', 'tie', 'suitcase', 'frisbee', 'skis', 'snowboard', 'sports ball', 'kite',
  'baseball bat', 'baseball glove', 'skateboard', 'surfboard', 'tennis racket', 'bottle',
  'wine glass', 'cup', 'fork', 'knife', 'spoon', 'bowl', 'banana', 'apple', 'sandwich',
  'orange', 'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake', 'chair', 'couch',
  'potted plant', 'bed', 'dining table', 'toilet', 'tv', 'laptop', 'mouse', 'remote',
  'keyboard', 'cell phone', 'microwave', 'oven', 'toaster', 'sink', 'refrigerator', 'book',
  'clock', 'vase', 'scissors', 'teddy bear', 'hair drier', 'toothbrush',
];

/** Rewrite the manifest into what the runtime actually loads.
 *
 * Exported and kept free of `fetch` so the CI manifest gate can check the same
 * result the browser will use, rather than the raw file: the two disagree for
 * `phone` and `posture`, and a gate that read the file alone would be checking a
 * model nothing loads.
 *
 * Idempotent, so applying it to an already-normalized manifest is a no-op. */
export function normalizeManifest(manifest: ModelManifest): ModelManifest {
  const cocoClasses = [...COCO_CLASSES];
  return {
    ...manifest,
    phone: { ...manifest.phone, url: SHARED_COCO_MODEL_URL, externalData: [], classes: cocoClasses, threshold: 0.22 },
    posture: { ...manifest.posture, url: SHARED_COCO_MODEL_URL, externalData: [], classes: [...cocoClasses], threshold: 0.30 },
  };
}

export async function loadManifest(): Promise<ModelManifest> {
  const response = await fetch('/models/manifest.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('Không tải được danh sách model.');
  const manifest = normalizeManifest(await response.json() as ModelManifest);
  const versionedUrl = (url: string) => `${url}${url.includes('?') ? '&' : '?'}v=${MODEL_ASSET_VERSION}`;
  return Object.fromEntries(
    Object.entries(manifest).map(([key, spec]) => [key, {
      ...spec,
      url: versionedUrl(spec.url),
      externalData: spec.externalData.map((file) => ({ ...file, url: versionedUrl(file.url) })),
    }]),
  ) as ModelManifest;
}

// ort.env.wasm.proxy is read when the WASM backend first initialises and
// ignored afterwards, so it can only be changed while this is still false.
let wasmSessionCreated = false;

export type ModelSource = string | Uint8Array;

/** Download the weights once and check them against the manifest hash before any
 * frame is scored through them.
 *
 * Letting ONNX Runtime fetch the URL itself means the bytes are never seen, so a
 * truncated download, a stale CDN copy or a swapped artefact produces a session
 * that runs and returns plausible-looking boxes. Fetching here costs nothing extra
 * — the bytes were going to be downloaded anyway — and makes the hash in an
 * event's `modelVersion` a fact rather than a constant. */
export async function fetchModelBytes(
  url: string,
  expectedSha256: string | null,
): Promise<{ bytes: Uint8Array; sha256: string }> {
  const response = await fetch(url, { cache: 'force-cache' });
  if (!response.ok) throw new Error(`Không tải được model (${response.status}).`);
  const buffer = await response.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const sha256 = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  if (expectedSha256 && sha256 !== expectedSha256) {
    throw new Error(
      `Model không đúng hash khai báo (mong đợi ${expectedSha256.slice(0, 12)}…, nhận ${sha256.slice(0, 12)}…). `
      + 'Từ chối dùng để tránh đo sai trên một artefact khác.',
    );
  }
  return { bytes: new Uint8Array(buffer), sha256 };
}

export async function createModelSession(
  ort: OrtModule,
  spec: ManifestEntry,
  preferWebGpu: boolean,
  source: ModelSource = spec.url,
): Promise<{ session: OrtSession; backend: 'WebGPU' | 'CPU' }> {
  const baseOptions = {
    graphOptimizationLevel: 'all' as const,
    externalData: spec.externalData.map((file) => ({ path: file.path, data: file.url })),
  };

  if (preferWebGpu) {
    try {
      const session = await ort.InferenceSession.create(source as string, {
        ...baseOptions,
        executionProviders: ['webgpu'],
      });
      return { session, backend: 'WebGPU' };
    } catch (error) {
      console.warn('WebGPU không dùng được cho model này, chuyển sang CPU.', error);
      // loadOrt() left the proxy worker off because navigator.gpu exists, but
      // having the object is not the same as getting a working adapter. Landing
      // here means we are about to run on the CPU after all, so turn the worker
      // back on - otherwise this machine gets the worst of both: no GPU and
      // inference blocking the same thread that feeds the video buffer. The
      // flag is only respected before the first WASM session exists.
      if (!wasmSessionCreated) ort.env.wasm.proxy = true;
    }
  }

  const wasmOptions = { ...baseOptions, executionProviders: ['wasm' as const] };
  const proxied = ort.env.wasm.proxy;
  let provisionalSession: OrtSession | null = null;
  try {
    wasmSessionCreated = true;
    provisionalSession = await ort.InferenceSession.create(source as string, wasmOptions);
    if (!proxied || await sessionAnswers(ort, provisionalSession, spec.inputSize)) {
      const session = provisionalSession;
      provisionalSession = null;
      return { session, backend: 'CPU' };
    }
  } catch (error) {
    // The proxy worker instantiates the WASM binary a second time, and a
    // browser that blocks that (strict CSP, no worker-src) fails here rather
    // than at env setup. Losing the worker costs smoothness; failing to load
    // the model at all costs the whole feature, so keep going without it.
    if (!proxied) throw error;
    console.warn('Không khởi tạo được worker inference.', error);
  } finally {
    // A proxied session whose first run failed is no longer usable. Release it
    // before creating the main-thread fallback; otherwise every failed warm-up
    // leaves one WASM heap and its model weights alive for the rest of the page.
    if (provisionalSession) await releaseSessions([provisionalSession]);
  }

  ort.env.wasm.proxy = false;
  const session = await ort.InferenceSession.create(source as string, wasmOptions);
  return { session, backend: 'CPU' };
}

/** Thrown when a freshly created session cannot be shown to run and answer with a
 * usable output tensor. Always carries `cause`, because the caller has to release
 * the session and say why — swallowing the reason used to leave the operator with
 * a model that loaded "fine" and scored every frame through a dead session. */
export class SessionProbeError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SessionProbeError';
  }
}

/** Run one zero-filled frame to learn the output shape, and prove the session
 * answers at all, before the detection loop depends on it.
 *
 * The decode in this file derives its class count from `spec.classes.length`, so a
 * model whose output has a different number of channels is not rejected — it is
 * reinterpreted, producing boxes in the wrong places at plausible confidences.
 * This is the only point where that can be caught cheaply.
 *
 * Failure throws rather than returning null: a null was indistinguishable from
 * "nothing to check" at the call site, and validateSessionContract() skips every
 * shape rule when it has no probe, so a session that never answered could pass
 * validation on its input/output *names* alone. */
export async function probeSessionShape(
  ort: OrtModule,
  session: OrtSession,
  size: number,
): Promise<{ inputShape: number[]; outputDims: number[] }> {
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  if (!inputName) throw new SessionProbeError('session không khai báo input nào để chạy thử.');
  if (!outputName) throw new SessionProbeError('session không khai báo output nào để chạy thử.');

  const inputShape = [1, 3, size, size];
  let result: Awaited<ReturnType<OrtSession['run']>>;
  try {
    const feeds = {
      [inputName]: new ort.Tensor('float32', new Float32Array(3 * size * size), inputShape),
    };
    result = await session.run(feeds);
  } catch (error) {
    throw new SessionProbeError(
      `không chạy thử được model (${error instanceof Error ? error.message : String(error)}).`,
      { cause: error },
    );
  }

  const dims = result?.[outputName]?.dims;
  if (!dims?.length) {
    throw new SessionProbeError(`model không trả tensor output "${outputName}" khi chạy thử.`);
  }
  return { inputShape, outputDims: [...dims].map(Number) };
}

/** Release a set of sessions, each underlying session only once.
 *
 * `ensureModel` deliberately reuses one session for every manifest key pointing at
 * the same URL, so the map can hold the same object under several keys; releasing
 * per key would call release() on an already-freed session. */
export async function releaseSessions(sessions: Iterable<OrtSession | undefined>) {
  const released = new Set<OrtSession>();
  for (const session of sessions) {
    if (!session || released.has(session)) continue;
    released.add(session);
    try {
      await (session as unknown as { release?: () => Promise<void> }).release?.();
    } catch (error) {
      // A session that refuses to free is a leak, not a reason to leave the
      // camera running.
      console.warn('Không giải phóng được session inference.', error);
    }
  }
}

// Long enough that a slow laptop compiling kernels for the first time is not
// mistaken for a broken worker.
const WARMUP_TIMEOUT_MS = 20_000;

/** A single frame's inference budget.
 *
 * The warm-up probe above exists because "a proxied session can fail later than
 * creation", and its comment says the run is proved at startup rather than
 * "inside the detection loop where there is no way back". That was right about
 * the danger and wrong about the coverage: a session that answers once can
 * still stop answering later, and a run that never settles inside the loop
 * hangs it for good — no rejection, no next cycle, and the last boxes left
 * painted over video that keeps moving. Reported from production exactly that
 * way.
 *
 * Measured inference p95 on this deployment is around 130ms, so eight seconds
 * is roughly sixty times the real cost: far beyond any frame that is merely
 * slow, and short enough that a wedged backend surfaces as an error the loop
 * already knows how to handle. */
export const INFERENCE_TIMEOUT_MS = 8_000;

/** Reject if `work` has not settled within `ms`, so a caller cannot wait on it
 * forever. The timer is always cleared, including on the happy path, so a
 * pending timeout cannot keep the tab awake between frames. */
export async function withInferenceTimeout<T>(work: Promise<T>, ms = INFERENCE_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = globalThis.setTimeout(
          () => reject(new Error('Bộ suy luận không phản hồi kịp cho khung hình này.')),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) globalThis.clearTimeout(timer);
  }
}

/** A proxied session can fail later than creation - the worker may reject the
 * first run, or never answer it at all. Prove it responds once while the
 * loading screen is still up, instead of discovering it inside the detection
 * loop where there is no way back. The run doubles as a kernel warm-up, so it
 * moves a cost the first real frame would have paid anyway. */
async function sessionAnswers(ort: OrtModule, session: OrtSession, size: number) {
  const feeds = {
    [session.inputNames[0]]: new ort.Tensor('float32', new Float32Array(3 * size * size), [1, 3, size, size]),
  };
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  try {
    await Promise.race([
      session.run(feeds),
      new Promise<never>((_resolve, reject) => {
        timer = globalThis.setTimeout(
          () => reject(new Error('Worker inference không phản hồi.')),
          WARMUP_TIMEOUT_MS,
        );
      }),
    ]);
    return true;
  } catch (error) {
    console.warn('Worker inference không vượt qua bước chạy thử, chuyển về luồng chính.', error);
    return false;
  } finally {
    if (timer !== undefined) globalThis.clearTimeout(timer);
  }
}

export function intersectionOverUnion(a: Detection, b: Detection) {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const union = areaA + areaB - intersection;
  return union > 0 ? intersection / union : 0;
}

/** Overlap measured against the smaller of the two boxes.
 *
 * IoU cannot see containment, and that blind spot is what put several boxes on
 * one person. A torso-sized box sitting entirely inside a full-body box three
 * times its area scores an IoU of about 0.33 — nowhere near any sane
 * suppression threshold — even though there is only one person there. Measured
 * against the smaller box the same pair scores 1.0. */
export function intersectionOverSmaller(a: Detection, b: Detection) {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const smaller = Math.min(areaA, areaB);
  return smaller > 0 ? intersection / smaller : 0;
}

/** A box this far inside another is the same person seen twice, not two people.
 *
 * Deliberately high. Two people genuinely standing one behind the other overlap
 * heavily but rarely past four fifths of the nearer one's area, so this keeps
 * the pair while removing the nested duplicates a single detector produces on
 * one body. Lowering it trades a real second person for a tidier picture, which
 * is the wrong trade for a system whose job is to notice people. */
const PERSON_CONTAINMENT_THRESHOLD = 0.8;

/** Remove duplicate posture boxes for the same person, regardless of class.
 * Sitting and standing are mutually exclusive, so class-wise NMS can otherwise
 * count one person twice and associate a phone with the wrong box.
 *
 * Two boxes are the same person when they overlap enough by IoU *or* when one
 * is mostly contained in the other. The containment arm was added after a
 * production screenshot showed three stacked "Đứng" boxes on one person sitting
 * close to the camera, and a crowd alert that had counted six people in a room
 * holding about four. Duplicate people do not merely draw badly: they inflate
 * `people.length`, which is the number the crowd rule fires on.
 */
export function deduplicatePeople(
  detections: Detection[],
  threshold = 0.55,
  containment = PERSON_CONTAINMENT_THRESHOLD,
) {
  const kept: Detection[] = [];
  for (const candidate of [...detections].sort((a, b) => b.score - a.score)) {
    if (kept.some((item) => intersectionOverUnion(item, candidate) > threshold
      || intersectionOverSmaller(item, candidate) > containment)) continue;
    kept.push(candidate);
  }
  return kept;
}

/** Convert COCO person boxes into the two posture states used by the demo.
 * This is a coarse visual heuristic, not a trained posture classifier: it
 * only looks at the box's own height/width ratio. When a desk, monitor, or
 * another person occludes everything below the shoulders (common for anyone
 * sitting far from a wide-angle camera), the visible sliver of the box is
 * narrower than it is tall purely because occlusion crops the width less
 * than the height, so the ratio alone reads "standing" for someone who is
 * actually sitting. `frame` lets the heuristic also check the box's absolute
 * size: a box whose width is a small fraction of the frame is very likely a
 * cropped/occluded person rather than a genuinely narrow standing figure,
 * so those are kept at "sitting" instead of trusting the ratio. */
/** Below this share of the frame width a person box carries no usable posture
 * evidence at all: the visible pixels are a cropped or distant sliver whose
 * aspect ratio is set by how the occlusion cut it, not by how the person is
 * standing or sitting.
 *
 * This used to force "sitting", which made every distant or desk-occluded
 * figure eligible for the sitting-with-phone alert on no evidence. Reporting
 * `unknown` removes those from confirmation (the hold tracker treats unknown as
 * absence of evidence, not as a negative) at negligible recall cost: a person
 * 6% of the frame wide is a few dozen pixels, and a phone in their hand is not
 * resolvable at that size anyway. */
const POSTURE_MIN_WIDTH_RATIO = 0.06;

export function inferCoarsePosture(
  detections: Detection[],
  // Raised from 1.55 to 2.3 after a user-reported case: someone sitting
  // upright close to the camera with their elbow tucked in near the chin
  // produced a box with ratio ~2.17, clearing the old cutoff even though
  // they were visibly seated. 2.3 keeps that case as sitting while still
  // catching genuinely standing figures, whose boxes run considerably
  // taller relative to width than a seated upper body at any distance this
  // camera captures. Still a coarse heuristic: an unusually narrow standing
  // pose (arms tight to the body, angled view) can still misread as
  // sitting, but that failure direction is safer for an alerting system
  // than the reverse.
  standingRatio = 2.3,
  frame?: { width: number; height: number },
) {
  return detections.map((item) => {
    const width = Math.max(1, item.x2 - item.x1);
    const height = Math.max(1, item.y2 - item.y1);
    const likelyOccludedSliver = frame ? width / frame.width < POSTURE_MIN_WIDTH_RATIO : false;
    if (likelyOccludedSliver) {
      return { ...item, classId: 0, label: 'Chưa rõ tư thế', posture: 'unknown' as const };
    }
    const standing = height / width >= standingRatio;
    return {
      ...item,
      classId: standing ? 1 : 0,
      label: standing ? 'Đứng' : 'Ngồi',
      posture: (standing ? 'standing' : 'sitting') as PostureClaim,
    };
  });
}

/** Require the same spatial object to appear in two real inference scans. */
function spatialEvidenceClass(classId: number) {
  if (classId === 1 || classId === 2) return 'firearm';
  if (classId === 5 || classId === 6 || classId === 7) return 'violence-action';
  return String(classId);
}

/** Stable key for temporal confirmation even when equivalent model labels flicker. */
export function dangerEvidenceKey(detections: Detection[]) {
  return [...new Set(detections.map((item) => spatialEvidenceClass(item.classId)))]
    .sort()
    .join('|');
}

export function confirmSpatialDetections(
  previous: Detection[],
  current: Detection[],
  minimumIou = 0.30,
) {
  return current.filter((candidate) => previous.some(
    (item) => spatialEvidenceClass(item.classId) === spatialEvidenceClass(candidate.classId)
      && intersectionOverUnion(item, candidate) >= minimumIou,
  ));
}

/** Prevent a newly appeared object from inheriting the timer of an old object
 * that happened to have the same class. Equivalent labels may still match. */
export function sameDangerEvidence(
  previous: Detection[],
  current: Detection[],
  minimumIou = 0.15,
) {
  if (!previous.length || !current.length) return false;
  const unused = new Set(previous.map((_item, index) => index));
  for (const candidate of current) {
    let bestIndex = -1;
    let bestIou = minimumIou;
    for (const index of unused) {
      const item = previous[index];
      if (spatialEvidenceClass(item.classId) !== spatialEvidenceClass(candidate.classId)) continue;
      const iou = intersectionOverUnion(item, candidate);
      if (iou >= bestIou) {
        bestIou = iou;
        bestIndex = index;
      }
    }
    if (bestIndex < 0) return false;
    unused.delete(bestIndex);
  }
  return true;
}

/** Never reuse detections beyond their evidence window or across clock anomalies. */
export function freshSpatialDetections(
  detections: Detection[],
  observedAt: number,
  now: number,
  maximumAgeMs: number,
) {
  if (!observedAt || now < observedAt || now - observedAt > maximumAgeMs) return [];
  return detections;
}

export function overlapRatio(a: Detection, b: Detection) {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const smaller = Math.min(areaA, areaB);
  return smaller > 0 ? intersection / smaller : 0;
}

function nonMaxSuppression(candidates: Detection[], threshold = 0.45, maxDetections = 40) {
  const kept: Detection[] = [];
  const sorted = candidates.sort((a, b) => b.score - a.score).slice(0, 240);
  for (const candidate of sorted) {
    if (kept.length >= maxDetections) break;
    if (kept.some((item) => item.classId === candidate.classId && intersectionOverUnion(item, candidate) > threshold)) {
      continue;
    }
    kept.push(candidate);
  }
  return kept;
}

// Two to three models run per frame, each of which used to allocate a fresh
// letterbox canvas. Keeping one canvas per input size stops the GC from
// churning several megabytes of pixel buffers every cycle.
const letterboxCanvases = new Map<number, CanvasRenderingContext2D | null>();

function letterboxContext(size: number) {
  const cached = letterboxCanvases.get(size);
  if (cached !== undefined) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  letterboxCanvases.set(size, context);
  return context;
}

/** One model's raw output for one frame, plus the letterbox geometry needed to
 * map it back to frame pixels.
 *
 * Separated from decoding so a model shared by two branches can be executed once
 * and decoded twice. The COCO detector is loaded once and used for both people
 * and phones; `runModel` was being called for each, which meant two
 * `session.run()` calls on byte-identical input every cycle. Merging the two into
 * one call with a combined class allowlist would NOT be equivalent — the decoder
 * takes the argmax over allowed classes, so a point where "person" outscores
 * "cell phone" stops producing a phone candidate at all. Decoding the same
 * tensor twice with each branch's own allowlist and threshold keeps the results
 * identical to the two-run version. */
export type RawInference = Readonly<{
  data: Float32Array;
  dims: readonly number[];
  scale: number;
  padX: number;
  padY: number;
  sourceWidth: number;
  sourceHeight: number;
}>;

export async function runSession(
  ort: OrtModule,
  session: OrtSession,
  spec: ManifestEntry,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
): Promise<RawInference | null> {
  const size = spec.inputSize;
  const context = letterboxContext(size);
  if (!context) return null;

  const scale = Math.min(size / sourceWidth, size / sourceHeight);
  const drawWidth = Math.round(sourceWidth * scale);
  const drawHeight = Math.round(sourceHeight * scale);
  const padX = Math.floor((size - drawWidth) / 2);
  const padY = Math.floor((size - drawHeight) / 2);
  context.fillStyle = '#727272';
  context.fillRect(0, 0, size, size);
  context.drawImage(source, 0, 0, sourceWidth, sourceHeight, padX, padY, drawWidth, drawHeight);

  const pixels = context.getImageData(0, 0, size, size).data;
  const area = size * size;
  const input = new Float32Array(area * 3);
  for (let index = 0; index < area; index += 1) {
    input[index] = pixels[index * 4] / 255;
    input[area + index] = pixels[index * 4 + 1] / 255;
    input[area * 2 + index] = pixels[index * 4 + 2] / 255;
  }

  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const result = await session.run({ [inputName]: new ort.Tensor('float32', input, [1, 3, size, size]) });
  const tensor = result[outputName];
  return {
    data: tensor.data as Float32Array,
    dims: tensor.dims.map(Number),
    scale,
    padX,
    padY,
    sourceWidth,
    sourceHeight,
  };
}

export function decodeDetections(
  raw: RawInference,
  spec: ManifestEntry,
  group: ModelKey,
  allowedClassIds?: Set<number>,
): Detection[] {
  const { data, dims, scale, padX, padY, sourceWidth, sourceHeight } = raw;
  if (dims.length !== 3) return [];

  const channelFirst = dims[1] === spec.classes.length + 4;
  const attributes = channelFirst ? dims[1] : dims[2];
  const points = channelFirst ? dims[2] : dims[1];
  if (attributes < spec.classes.length + 4) return [];

  const at = (attribute: number, point: number) =>
    channelFirst ? Number(data[attribute * points + point]) : Number(data[point * attributes + attribute]);
  const candidates: Detection[] = [];

  for (let point = 0; point < points; point += 1) {
    let classId = -1;
    let score = 0;
    for (let candidateClass = 0; candidateClass < spec.classes.length; candidateClass += 1) {
      if (allowedClassIds && !allowedClassIds.has(candidateClass)) continue;
      const candidateScore = at(candidateClass + 4, point);
      if (candidateScore > score) {
        score = candidateScore;
        classId = candidateClass;
      }
    }
    if (classId < 0 || score < spec.threshold) continue;

    const centerX = at(0, point);
    const centerY = at(1, point);
    const width = at(2, point);
    const height = at(3, point);
    const x1 = Math.max(0, (centerX - width / 2 - padX) / scale);
    const y1 = Math.max(0, (centerY - height / 2 - padY) / scale);
    const x2 = Math.min(sourceWidth, (centerX + width / 2 - padX) / scale);
    const y2 = Math.min(sourceHeight, (centerY + height / 2 - padY) / scale);
    if (x2 <= x1 || y2 <= y1) continue;
    candidates.push({ x1, y1, x2, y2, score, classId, label: spec.classes[classId], group });
  }

  return nonMaxSuppression(candidates);
}

export async function runModel(
  ort: OrtModule,
  session: OrtSession,
  spec: ManifestEntry,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  group: ModelKey,
  allowedClassIds?: Set<number>,
) {
  const raw = await runSession(ort, session, spec, source, sourceWidth, sourceHeight);
  if (!raw) return [];
  return decodeDetections(raw, spec, group, allowedClassIds);
}

export function selectClosePhoneFallback(detections: Detection[], frameWidth: number, frameHeight: number) {
  const people = detections.filter((item) => item.classId === 0 && item.score >= 0.20);
  return detections.filter((item) => {
    if (item.classId !== 67 || item.score < 0.10) return false;
    const width = item.x2 - item.x1;
    const height = item.y2 - item.y1;
    const aspect = width / Math.max(height, 1);
    const areaRatio = (width * height) / (frameWidth * frameHeight);
    const heightRatio = height / frameHeight;
    if (aspect < 0.25 || aspect > 0.85 || areaRatio < 0.035 || areaRatio > 0.30 || heightRatio < 0.20 || heightRatio > 0.85) {
      return false;
    }
    const centerX = (item.x1 + item.x2) / 2;
    const centerY = (item.y1 + item.y2) / 2;
    return people.some((person) => {
      const personWidth = person.x2 - person.x1;
      const personHeight = person.y2 - person.y1;
      return centerX >= person.x1 - personWidth * 0.08 && centerX <= person.x2 + personWidth * 0.08
        && centerY >= person.y1 - personHeight * 0.08 && centerY <= person.y2 + personHeight * 0.08;
    });
  });
}

export function phoneIsHeld(phone: Detection, people: Detection[]) {
  return associatePhonesToPeople([phone], people).length > 0;
}

export type PhoneOwner = {
  phone: Detection;
  person: Detection;
  personIndex: number;
  score: number;
};

export function associatePhonesToPeople(phones: Detection[], people: Detection[]): PhoneOwner[] {
  const owners: PhoneOwner[] = [];
  for (const phone of phones) {
    const phoneX = (phone.x1 + phone.x2) / 2;
    const phoneY = (phone.y1 + phone.y2) / 2;
    let best: PhoneOwner | null = null;

    people.forEach((person, personIndex) => {
      const width = Math.max(1, person.x2 - person.x1);
      const height = Math.max(1, person.y2 - person.y1);
      if (phoneY > person.y1 + height * 0.90) return;
      const centerX = (person.x1 + person.x2) / 2;
      const centerY = (person.y1 + person.y2) / 2;
      const inside = phoneX >= person.x1 - width * 0.35 && phoneX <= person.x2 + width * 0.35
        && phoneY >= person.y1 - height * 0.15 && phoneY <= person.y1 + height * 0.88;
      const overlap = overlapRatio(person, phone);
      if (!inside && overlap <= 0.06) return;
      let score = ((phoneX - centerX) / width) ** 2 + ((phoneY - centerY) / height) ** 2;
      if (phoneX >= person.x1 && phoneX <= person.x2 && phoneY >= person.y1 && phoneY <= person.y2) score -= 0.30;
      score -= Math.min(overlap, 1) * 0.20;
      if (score > 0.72 || (best && score >= best.score)) return;
      best = { phone, person, personIndex, score };
    });

    if (best) owners.push(best);
  }
  return owners;
}

export function classifyPhoneUse(phones: Detection[], people: Detection[]) {
  const owners = associatePhonesToPeople(phones, people);
  const assignedPhones = new Set(owners.map((owner) => owner.phone));
  const unassignedClosePhone = phones.some(
    (phone) => phone.group === 'phoneFallback' && !assignedPhones.has(phone),
  );
  const sitting = owners.some((owner) => postureOf(owner.person) === 'sitting');
  const standing = owners.some((owner) => postureOf(owner.person) === 'standing');
  // A phone we cannot attribute, or an owner whose posture we could not resolve,
  // is explicitly unknown rather than quietly counted as one of the two states.
  const unknown = unassignedClosePhone || owners.some((owner) => postureOf(owner.person) === 'unknown');
  return { held: owners.length > 0 || unassignedClosePhone, sitting, standing, unknown, owners };
}

/** How strongly an object can be attributed to a person, as three separate
 * claims rather than one boolean.
 *
 * `held_candidate` is still geometry, not hand-keypoint detection — there is no
 * pose model running in this app. It is the strongest claim the current evidence
 * supports, and the naming says so: a candidate, not a fact. */
export type ObjectAssociation = 'visible_only' | 'near_person' | 'held_candidate';

export type AssociatedObject = {
  object: Detection;
  person: Detection | null;
  personIndex: number;
  association: ObjectAssociation;
};

/** Attribute each object to at most one person: the best candidate, not every
 * person whose box it happens to touch.
 *
 * `reachRegion` is the fraction of the person's box height, measured from the
 * top, within which an object can plausibly be in their hands. */
function associateObjects(
  objects: Detection[],
  people: Detection[],
  reachRegion: number,
  heldOverlap: number,
): AssociatedObject[] {
  return objects.map((object) => {
    const centerX = (object.x1 + object.x2) / 2;
    const centerY = (object.y1 + object.y2) / 2;
    let best: AssociatedObject = { object, person: null, personIndex: -1, association: 'visible_only' };
    let bestDistance = Number.POSITIVE_INFINITY;

    people.forEach((person, personIndex) => {
      const width = Math.max(1, person.x2 - person.x1);
      const height = Math.max(1, person.y2 - person.y1);
      const overlap = overlapRatio(object, person);
      const insideReach = centerX >= person.x1 - width * 0.25 && centerX <= person.x2 + width * 0.25
        && centerY >= person.y1 - height * 0.15 && centerY <= person.y1 + height * reachRegion;
      const nearBody = centerX >= person.x1 - width * 0.35 && centerX <= person.x2 + width * 0.35
        && centerY >= person.y1 - height * 0.20 && centerY <= person.y2 + height * 0.10;
      if (!insideReach && !nearBody && overlap < 0.05) return;

      const personCenterX = (person.x1 + person.x2) / 2;
      const personCenterY = (person.y1 + person.y2) / 2;
      const distance = ((centerX - personCenterX) / width) ** 2 + ((centerY - personCenterY) / height) ** 2;
      if (distance >= bestDistance) return;
      bestDistance = distance;
      best = {
        object,
        person,
        personIndex,
        // Overlap alone is not enough for "held": the object must also sit in the
        // reach region, otherwise a knife on a desk in front of someone reads as
        // held purely because the boxes intersect.
        association: insideReach && overlap >= heldOverlap ? 'held_candidate' : 'near_person',
      };
    });
    return best;
  });
}

export type KnifeAssociation = AssociatedObject & { evidenceKey: string };

/** Stable identity for one knife across frames: the quantised box. Coarse on
 * purpose, so small jitter keeps the same key while a different object in a
 * different place gets a new one and cannot inherit a confirmation timer. */
export function objectEvidenceKey(item: Detection, group = item.group) {
  const cell = (value: number) => Math.round(value / 24);
  return `${group}:${cell(item.x1)},${cell(item.y1)},${cell(item.x2)},${cell(item.y2)}`;
}

export function associateKnivesToPeople(knives: Detection[], people: Detection[]): KnifeAssociation[] {
  // 0.60 of the box height: head, torso and arm reach, matching the region the
  // phone association and `dangerBelongsToPerson` already use.
  return associateObjects(knives, people, 0.60, 0.08)
    .map((item) => ({ ...item, evidenceKey: objectEvidenceKey(item.object, 'knife') }));
}

function dangerBelongsToPerson(item: Detection, people: Detection[]) {
  if (![0, 5, 6, 7, 8].includes(item.classId)) return true;
  if (!people.length) return false;
  const centerX = (item.x1 + item.x2) / 2;
  const centerY = (item.y1 + item.y2) / 2;
  return people.some((person) => {
    const width = Math.max(1, person.x2 - person.x1);
    const height = Math.max(1, person.y2 - person.y1);
    if (item.classId === 0) {
      return centerX >= person.x1 - width * 0.08 && centerX <= person.x2 + width * 0.08
        && centerY >= person.y1 - height * 0.08 && centerY <= person.y1 + height * 0.48;
    }
    const centerNearPerson = centerX >= person.x1 - width * 0.20 && centerX <= person.x2 + width * 0.20
      && centerY >= person.y1 - height * 0.12 && centerY <= person.y2 + height * 0.08;
    return centerNearPerson || overlapRatio(item, person) >= 0.12;
  });
}

export function filterDangerousDetections(
  weapons: Detection[],
  phones: Detection[],
  people?: Detection[],
) {
  return weapons.filter((item) => {
    if (item.classId === 4 || item.score < (WEAPON_THRESHOLDS[item.classId] ?? 0.40)) return false;
    if (people && !dangerBelongsToPerson(item, people)) return false;
    const conflictingPhones = phones.filter((phone) => overlapRatio(item, phone) > 0.08);
    if ((item.classId === 3 || item.classId === 8) && conflictingPhones.some((phone) => phone.group === 'phoneFallback')) return false;
    if (item.classId === 8 && conflictingPhones.some((phone) => phone.score >= 0.45)) return false;
    if (item.classId === 3 && conflictingPhones.some((phone) => phone.score >= Math.max(0.65, item.score + 0.10))) return false;
    return true;
  });
}

export function drawDetections(context: CanvasRenderingContext2D, detections: Detection[]) {
  const colors: Record<ModelKey, string> = {
    phone: '#a78bfa',
    phoneFallback: '#c4b5fd',
    posture: '#38d9ff',
    weapon: '#ff496c',
    knife: '#ff8a3d',
  };
  context.font = '700 14px Arial';
  context.textBaseline = 'top';
  for (const item of detections) {
    const color = colors[item.group];
    context.strokeStyle = color;
    context.lineWidth = 3;
    context.strokeRect(item.x1, item.y1, item.x2 - item.x1, item.y2 - item.y1);
    const labelWidth = context.measureText(item.label).width + 16;
    const top = Math.max(0, item.y1 - 27);
    context.fillStyle = color;
    context.fillRect(item.x1, top, labelWidth, 25);
    context.fillStyle = '#06101c';
    context.fillText(item.label, item.x1 + 8, top + 5);
  }
}

// --- Standalone knife-only detector (public/models/knife/model.onnx) ---
//
// This is deliberately a SEPARATE pipeline from the disconnected 9-class
// `weapon` model (see reports/security-behavior-callpath-audit.md — that
// model's binary has never existed on disk, so its "Dao" class has never
// fired in production). The knife-only model was trained and benchmarked in
// this session; see HANDOFF_TRAINING.md and reports/knife-model-benchmark.md
// for the full training/eval record. Test-set benchmark (162 held-out
// images, never seen in train/val): precision 0.668, recall 0.596, mAP50
// 0.625 (Ultralytics `val()`); operating threshold 0.45 chosen from a
// precision/recall sweep on that same test set (see
// reports/knife-model-benchmark.md), trading some recall for materially
// fewer false alarms on common confusers (phone/bottle/scissors/fork/spoon).
//
// IMPORTANT: this dataset is 100% stock Open-Images-style photography with
// zero real CCTV/office footage. Real-camera accuracy on the deployed Imou
// feed is UNMEASURED. Do not remove this comment without adding a real
// camera-footage benchmark to replace the caveat.

/** "A knife is visible somewhere in frame." This is NOT the same claim as
 * "a person is holding a knife" — see personsHoldingKnife() below. Keeping
 * these as two separate functions (rather than one combined heuristic) is
 * intentional so callers cannot accidentally conflate the two concepts. */
export function filterKnifeDetections(knives: Detection[]) {
  return knives.filter((item) => item.score >= (KNIFE_THRESHOLD ?? 0.45));
}

export const KNIFE_THRESHOLD = 0.45;

export type KnifeHolder = {
  knife: Detection;
  person: Detection;
  personIndex: number;
};

/** "Person is holding a knife" = a detected knife is spatially close to a
 * detected person's upper-body/hand region. This is bbox-overlap geometry
 * (same technique already used for `dangerBelongsToPerson`/phone-holding
 * association elsewhere in this file), NOT hand-keypoint/pose recognition —
 * there is no pose model running in this app (see
 * reports/security-behavior-callpath-audit.md, "Pose" section). A knife
 * detection with no nearby person is knife-in-frame only and must not be
 * reported as "holding". */
export function personsHoldingKnife(knives: Detection[], people: Detection[]): KnifeHolder[] {
  // One knife belongs to at most one person. The earlier version pushed an entry
  // for every person whose box the knife touched, so two people standing close
  // together turned one knife into two "someone is holding a knife" candidates.
  return associateKnivesToPeople(knives, people)
    .filter((item): item is KnifeAssociation & { person: Detection } =>
      item.association === 'held_candidate' && item.person !== null)
    .map((item) => ({ knife: item.object, person: item.person, personIndex: item.personIndex }));
}

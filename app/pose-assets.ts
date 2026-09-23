/**
 * The pose model and the runtime that executes it, pinned by hash.
 *
 * Deliberately not in public/models/manifest.json. That file is a contract for
 * ONNX detectors — tensor shape, class list, threshold — and every published
 * entry in it counts toward the dashboard's "MODEL x/y" and feeds the alert
 * path. The pose model is none of those things: it is a MediaPipe `.task`
 * bundle running in shadow, and nothing it says reaches an alert. Keeping it
 * here keeps the ONNX contract honest and the model count truthful.
 *
 * `scripts/check-model-manifest.ts` verifies every asset below against disk, so
 * the hashes cannot drift from the bytes that ship.
 */

export const POSE_MODEL = {
  url: '/models/pose/pose_landmarker_lite.task',
  bytes: 5_777_746,
  sha256: '59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a',
  source: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
  license: 'Apache-2.0',
} as const;

/** Self-hosted rather than fetched from a CDN: the CSP allows scripts only from
 * this origin, and under /models/ the files get the authenticated, revalidated
 * caching that keeps an 11.7 MB binary from downloading on every visit. The
 * module variant is the one a module worker can load (`import()` instead of
 * `importScripts`). Must match the installed @mediapipe/tasks-vision exactly —
 * app/pose-assets.test.ts compares the bytes. */
export const POSE_RUNTIME = {
  packageVersion: '1.0.1',
  loaderUrl: '/models/pose/mediapipe-1.0.1/vision_wasm_module_internal.js',
  loaderBytes: 323_415,
  loaderSha256: 'da8934057f147b622e82cfb4c0dbd85461c598e268588b5a8ba9ca963a8ff82d',
  wasmUrl: '/models/pose/mediapipe-1.0.1/vision_wasm_module_internal.wasm',
  wasmBytes: 11_756_972,
  wasmSha256: '2dabd8e23c60984628beb7bb338764c81a08e6837145273f59578684b5d53c1b',
} as const;

export type PoseAsset = Readonly<{ key: string; url: string; bytes: number; sha256: string }>;

export const POSE_ASSETS: readonly PoseAsset[] = [
  { key: 'pose.model', url: POSE_MODEL.url, bytes: POSE_MODEL.bytes, sha256: POSE_MODEL.sha256 },
  { key: 'pose.loader', url: POSE_RUNTIME.loaderUrl, bytes: POSE_RUNTIME.loaderBytes, sha256: POSE_RUNTIME.loaderSha256 },
  { key: 'pose.wasm', url: POSE_RUNTIME.wasmUrl, bytes: POSE_RUNTIME.wasmBytes, sha256: POSE_RUNTIME.wasmSha256 },
];

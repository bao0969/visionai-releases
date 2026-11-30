/**
 * The pose model and the runtime that executes it, pinned by hash.
 *
 * Deliberately not in public/models/manifest.json. That file is a contract for
 * ONNX detectors — tensor shape, class list, threshold — and every published
 * entry in it counts toward the dashboard's "MODEL x/y" and feeds the alert
 * path. The pose model is none of those things: it is a MediaPipe `.task`
 * bundle whose verdicts refine posture through lib/ai/posture-fusion.ts and
 * never alert on their own. Keeping it here keeps the ONNX contract honest and
 * the model count truthful.
 *
 * `scripts/check-model-manifest.ts` verifies every asset below against disk, so
 * the hashes cannot drift from the bytes that ship.
 */

/** The full variant, not lite. Measured on POLAR test with thresholds tuned
 * for each on val: at the same 2% standing-read-as-sitting limit, coverage
 * 66.4% vs 62.4%, and at the highest sit recall either reaches (~68%) it reads
 * standing as sitting 1.9% of the time where lite needs 3.1-4.6%. Cost:
 * ~16% more CPU per person (44 vs 38 ms) and 3.6 MB more to download once. */
export const POSE_MODEL = {
  url: '/models/pose/pose_landmarker_full.task',
  bytes: 9_398_198,
  sha256: '4eaa5eb7a98365221087693fcc286334cf0858e2eb6e15b506aa4a7ecdcec4ad',
  source: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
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

/** Fall/running classifier for the action shadow (lib/ai/action-shadow.ts),
 * written by `training/train_pose_action.py --cadence browser --export`.
 * Fetched only when NEXT_PUBLIC_VISIONAI_ACTION_SHADOW is on; it counts and
 * never alerts. Trained on public clips only, see
 * reports/fall-transition-20261125.md (lie-down-weighted retrain + rapid fall transition). */
export const ACTION_SHADOW_MODEL = {
  url: '/models/action-shadow/model.json',
  bytes: 23_614,
  sha256: 'e64e85fabab77b5280f05c9d9c6bd108bcdd0d73a0d902f79b58e3b75905e078',
} as const;

/** Fall-only v2 candidate (schema visionai.action_model.v2, 248 features, HGB,
 * threshold 0.975), trained by Claude Code on the fall-study-90 HARE extension
 * plus the earlier public action clips. Runtime validation: 32/44 falls within
 * 3 s, 4/320 false clips; the 90% recall target is not met. Loaded only when the
 * operator ticks "Model ngã v2 (thử nghiệm)", and its falls never send alerts.
 * Evidence: reports/claude-evidence-20261130/ on claude/bold-cannon-mnbgt2. */
export const ACTION_FALL_V2_MODEL = {
  url: '/models/action-shadow/fall-v2.json',
  bytes: 290_238,
  sha256: 'fafdf52401b0416849a7fa0f40c551b82043f1514dedd0c8077630eb96354b0b',
} as const;

export type PoseAsset = Readonly<{ key: string; url: string; bytes: number; sha256: string }>;

export const POSE_ASSETS: readonly PoseAsset[] = [
  { key: 'pose.model', url: POSE_MODEL.url, bytes: POSE_MODEL.bytes, sha256: POSE_MODEL.sha256 },
  { key: 'pose.loader', url: POSE_RUNTIME.loaderUrl, bytes: POSE_RUNTIME.loaderBytes, sha256: POSE_RUNTIME.loaderSha256 },
  { key: 'pose.wasm', url: POSE_RUNTIME.wasmUrl, bytes: POSE_RUNTIME.wasmBytes, sha256: POSE_RUNTIME.wasmSha256 },
  { key: 'action.model', url: ACTION_SHADOW_MODEL.url, bytes: ACTION_SHADOW_MODEL.bytes, sha256: ACTION_SHADOW_MODEL.sha256 },
  { key: 'action.fall_v2', url: ACTION_FALL_V2_MODEL.url, bytes: ACTION_FALL_V2_MODEL.bytes, sha256: ACTION_FALL_V2_MODEL.sha256 },
];

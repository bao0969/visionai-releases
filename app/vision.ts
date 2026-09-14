import {
  createModelSession as createBaseModelSession,
  decodeDetections,
  runSession as runBaseSession,
  type ManifestEntry,
  type ModelKey,
  type ModelSource,
  type OrtSession,
} from './vision-base.ts';
import {
  secondaryInferencePolicy,
  secondaryScanDue,
  updateInferenceEwma,
  type InferenceBackend,
  type SecondaryInferenceGroup,
  type SecondaryInferencePolicy,
} from '../lib/ai/inference-scheduler.ts';

// Keep the stable public surface of the original implementation. Explicit
// exports below override the three runtime functions that need scheduling
// instrumentation; every other helper/type remains byte-for-byte unchanged in
// vision-base.ts so this optimization has a very small regression surface.
export * from './vision-base.ts';

type OrtModule = typeof import('onnxruntime-web/webgpu');

type SessionRuntime = Readonly<{
  backend: InferenceBackend;
  modelUrl: string;
}>;

type SecondaryRuntime = {
  lastRealRunAtMs: number;
  candidateActive: boolean;
};

const sessionRuntime = new WeakMap<OrtSession, SessionRuntime>();
const secondaryRuntime = new WeakMap<OrtSession, Map<SecondaryInferenceGroup, SecondaryRuntime>>();
let primaryInferenceEwmaMs = 0;
let lastSchedulerDiagnosticAtMs = 0;

function runtimeNowMs() {
  return globalThis.performance?.now?.() ?? Date.now();
}

function isPrimaryCocoSpec(spec: ManifestEntry) {
  return spec.url.includes('/models/coco/model.onnx');
}

function secondaryState(session: OrtSession, group: SecondaryInferenceGroup) {
  let byGroup = secondaryRuntime.get(session);
  if (!byGroup) {
    byGroup = new Map();
    secondaryRuntime.set(session, byGroup);
  }
  let state = byGroup.get(group);
  if (!state) {
    state = { lastRealRunAtMs: 0, candidateActive: false };
    byGroup.set(group, state);
  }
  return state;
}

function candidatePresent(group: SecondaryInferenceGroup, detections: ReturnType<typeof decodeDetections>) {
  // The fallback model emits people and phones. A person by itself is not a
  // reason to boost that optional branch; only an actual phone candidate is.
  return group === 'phoneFallback'
    ? detections.some((item) => item.classId === 67)
    : detections.length > 0;
}

function maybeLogScheduler(
  group: SecondaryInferenceGroup,
  backend: InferenceBackend,
  policy: SecondaryInferencePolicy,
  action: 'run' | 'skip',
) {
  const now = runtimeNowMs();
  if (now - lastSchedulerDiagnosticAtMs < 5_000) return;
  lastSchedulerDiagnosticAtMs = now;
  const primary = primaryInferenceEwmaMs > 0 ? `${primaryInferenceEwmaMs.toFixed(0)}ms` : 'warming-up';
  console.debug(
    `[VisionAI scheduler] backend=${backend} primary=${primary} secondary=${group}`
    + ` profile=${policy.profile} interval=${policy.minIntervalMs}ms action=${action}`,
  );
}

/** Diagnostic hook for support/debug screens without coupling the scheduler to React. */
export function getAdaptiveInferenceDiagnostics() {
  return {
    primaryInferenceMs: primaryInferenceEwmaMs,
    target: 'GTX1650-low-vram',
  } as const;
}

/** Capture the backend selected by the existing loader without changing any of
 * its fallback, probing, hashing, or release semantics. */
export async function createModelSession(
  ort: OrtModule,
  spec: ManifestEntry,
  preferWebGpu: boolean,
  source: ModelSource = spec.url,
): Promise<{ session: OrtSession; backend: InferenceBackend }> {
  const result = await createBaseModelSession(ort, spec, preferWebGpu, source);
  sessionRuntime.set(result.session, { backend: result.backend, modelUrl: spec.url });
  return result;
}

/** Time the exact same inference implementation and maintain a smoothed primary
 * latency estimate. The primary COCO detector is never throttled here. */
export async function runSession(
  ort: OrtModule,
  session: OrtSession,
  spec: ManifestEntry,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
) {
  const startedAt = runtimeNowMs();
  const result = await runBaseSession(ort, session, spec, source, sourceWidth, sourceHeight);
  const elapsedMs = Math.max(0, runtimeNowMs() - startedAt);
  if (isPrimaryCocoSpec(spec)) {
    primaryInferenceEwmaMs = updateInferenceEwma(primaryInferenceEwmaMs, elapsedMs);
  }
  return result;
}

/**
 * Adaptive wrapper for optional models only.
 *
 * COCO/person/phone stays on every scored frame exactly as before. Knife and the
 * close-phone fallback are allowed to back off while idle based on the measured
 * COCO latency and selected backend. Once either branch produces a candidate,
 * throttling is disabled until a real follow-up scan clears it, preserving the
 * existing two-real-scan temporal confirmation contract.
 */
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
  if (group !== 'knife' && group !== 'phoneFallback') {
    const raw = await runSession(ort, session, spec, source, sourceWidth, sourceHeight);
    if (!raw) return [];
    return decodeDetections(raw, spec, group, allowedClassIds);
  }

  const secondaryGroup: SecondaryInferenceGroup = group;
  const state = secondaryState(session, secondaryGroup);
  const backend = sessionRuntime.get(session)?.backend ?? 'CPU';
  const policy = secondaryInferencePolicy({
    backend,
    primaryInferenceMs: primaryInferenceEwmaMs,
    group: secondaryGroup,
    candidateActive: state.candidateActive,
  });
  const now = runtimeNowMs();

  if (!secondaryScanDue(now, state.lastRealRunAtMs, policy)) {
    maybeLogScheduler(secondaryGroup, backend, policy, 'skip');
    // Returning no detections while idle is conservative and cannot create a
    // false temporal confirmation. Candidate-active mode never takes this path.
    return [];
  }

  const raw = await runSession(ort, session, spec, source, sourceWidth, sourceHeight);
  state.lastRealRunAtMs = runtimeNowMs();
  if (!raw) {
    state.candidateActive = false;
    return [];
  }

  const detections = decodeDetections(raw, spec, group, allowedClassIds);
  state.candidateActive = candidatePresent(secondaryGroup, detections);
  maybeLogScheduler(secondaryGroup, backend, policy, 'run');
  return detections;
}

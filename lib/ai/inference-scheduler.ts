export type InferenceBackend = 'WebGPU' | 'CPU';
export type SecondaryInferenceGroup = 'knife' | 'phoneFallback';

export type SecondaryInferencePolicy = Readonly<{
  minIntervalMs: number;
  staleAfterMs: number;
  profile: 'fast-webgpu' | 'balanced-webgpu' | 'slow-webgpu' | 'cpu' | 'slow-cpu' | 'candidate-boost';
}>;

export type SecondaryInferencePolicyInput = Readonly<{
  backend: InferenceBackend;
  primaryInferenceMs: number;
  group: SecondaryInferenceGroup;
  candidateActive: boolean;
}>;

/**
 * Smooth noisy per-frame timings without reacting to one slow frame. Keeping the
 * scheduler deterministic and tiny matters more than squeezing out a few extra
 * scans: the primary COCO pass must remain the priority on low-VRAM laptops.
 */
export function updateInferenceEwma(previousMs: number, sampleMs: number, alpha = 0.25) {
  if (!Number.isFinite(sampleMs) || sampleMs <= 0) return previousMs;
  if (!Number.isFinite(previousMs) || previousMs <= 0) return sampleMs;
  const weight = Math.min(1, Math.max(0.05, alpha));
  return previousMs * (1 - weight) + sampleMs * weight;
}

/**
 * Policy tuned for the project's fixed GTX 1650 / Windows target, while still
 * behaving safely if WebGPU falls back to WASM/CPU.
 *
 * Important: once a secondary model has produced a candidate, throttling is
 * disabled (`minIntervalMs = 0`) until a real follow-up scan clears it. This
 * preserves the existing two-scan spatial confirmation semantics instead of
 * treating a cached result as fresh evidence.
 */
export function secondaryInferencePolicy(input: SecondaryInferencePolicyInput): SecondaryInferencePolicy {
  if (input.candidateActive) {
    return {
      minIntervalMs: 0,
      staleAfterMs: input.group === 'knife' ? 1_500 : 1_200,
      profile: 'candidate-boost',
    };
  }

  const measuredMs = Number.isFinite(input.primaryInferenceMs) && input.primaryInferenceMs > 0
    ? input.primaryInferenceMs
    : input.backend === 'CPU' ? 450 : 120;

  if (input.backend === 'CPU') {
    const slow = measuredMs >= 450;
    return {
      minIntervalMs: input.group === 'knife'
        ? (slow ? 2_600 : 1_800)
        : (slow ? 2_200 : 1_500),
      staleAfterMs: input.group === 'knife' ? 1_000 : 900,
      profile: slow ? 'slow-cpu' : 'cpu',
    };
  }

  if (measuredMs >= 180) {
    return {
      minIntervalMs: input.group === 'knife' ? 1_200 : 950,
      staleAfterMs: input.group === 'knife' ? 1_100 : 950,
      profile: 'slow-webgpu',
    };
  }
  if (measuredMs >= 100) {
    return {
      minIntervalMs: input.group === 'knife' ? 850 : 700,
      staleAfterMs: input.group === 'knife' ? 1_250 : 1_050,
      profile: 'balanced-webgpu',
    };
  }
  return {
    minIntervalMs: input.group === 'knife' ? 600 : 450,
    staleAfterMs: input.group === 'knife' ? 1_500 : 1_200,
    profile: 'fast-webgpu',
  };
}

export function secondaryScanDue(nowMs: number, lastRealRunAtMs: number, policy: SecondaryInferencePolicy) {
  if (!Number.isFinite(nowMs)) return true;
  if (!Number.isFinite(lastRealRunAtMs) || lastRealRunAtMs <= 0) return true;
  if (nowMs < lastRealRunAtMs) return true;
  return nowMs - lastRealRunAtMs >= policy.minIntervalMs;
}

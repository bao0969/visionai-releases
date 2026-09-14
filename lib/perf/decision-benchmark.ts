/**
 * A repeatable workload for the decision core, so a regression in it can be
 * caught by a machine instead of by an operator watching a laggy feed.
 *
 * `evaluateFrame` is the one part of the loop that runs on every frame, has no
 * native dependency, and is entirely ours — the ONNX session's cost belongs to
 * the runtime and the GPU, and cannot be gated in CI. So this is the piece worth
 * measuring there.
 *
 * The workload is deterministic: same track ids, same scores, same timings every
 * run. A benchmark whose input wanders cannot tell a slower machine from a
 * slower algorithm.
 */

import {
  createDecisionState,
  DEFAULT_DECISION_OPTIONS,
  evaluateFrame,
  type FrameObservation,
  type KnifeObservation,
  type PersonObservation,
  type PhoneObservation,
} from '../ai/decision-engine.ts';

export type BenchmarkShape = Readonly<{
  /** People tracked in each frame. The number the cost should scale with. */
  people: number;
  frames: number;
}>;

const FRAME_INTERVAL_MS = 100;

function people(count: number, frameIndex: number): PersonObservation[] {
  return Array.from({ length: count }, (_unused, index) => ({
    trackId: index + 1,
    detectionScore: 0.7 + ((index + frameIndex) % 3) * 0.05,
    // Deterministic but not uniform: a run where every person is identical would
    // let a lookup that collapsed to a single entry pass as if it scaled.
    posture: (index + frameIndex) % 3 === 0 ? 'standing' : 'sitting',
    postureAgreement: 0.6 + ((index * 7 + frameIndex) % 4) * 0.1,
  }));
}

function phones(count: number, frameIndex: number): PhoneObservation[] {
  return Array.from({ length: Math.max(1, Math.floor(count / 2)) }, (_unused, index) => ({
    score: 0.55 + ((index + frameIndex) % 3) * 0.1,
    association: 'held_candidate',
    ownerTrackId: (index * 2) + 1,
  }));
}

function knives(count: number, frameIndex: number): KnifeObservation[] {
  return Array.from({ length: Math.max(1, Math.floor(count / 4)) }, (_unused, index) => ({
    score: 0.6 + ((index + frameIndex) % 2) * 0.1,
    association: 'held_candidate',
    ownerTrackId: (index * 4) + 1,
    evidenceKey: `knife-${index}`,
  }));
}

export function benchmarkFrame(shape: BenchmarkShape, frameIndex: number): FrameObservation {
  const captureTime = frameIndex * FRAME_INTERVAL_MS;
  return {
    cameraId: 'bench-1',
    frame: {
      status: 'fresh',
      frameId: frameIndex,
      mediaTime: captureTime / 1000,
      captureTime,
      frozenForMs: 0,
      discontinuity: false,
    },
    quality: { compromised: false, reason: 'ok' },
    people: people(shape.people, frameIndex),
    phones: phones(shape.people, frameIndex),
    knives: knives(shape.people, frameIndex),
    intrusionTrackIds: Array.from({ length: Math.max(1, shape.people >> 2) }, (_u, index) => index + 1),
    intrusionEntries: frameIndex % 20 === 0 ? [1] : [],
    zoneEnabled: true,
    modelVersion: 'bench',
    configVersion: 'bench',
  };
}

/**
 * Milliseconds for one pass over the workload, taken as the MINIMUM of
 * `repeats` passes.
 *
 * The minimum, not the mean: timing noise on a shared machine only ever adds —
 * a scheduler preemption or another process makes a pass slower, never faster.
 * The fastest pass is therefore the closest thing available to the cost of the
 * work itself, and it is what makes this stable enough to fail a build on.
 */
export function benchmarkDecisionCore(shape: BenchmarkShape, repeats = 5): number {
  const frames = Array.from({ length: shape.frames }, (_unused, index) => benchmarkFrame(shape, index));
  let fastest = Infinity;
  for (let pass = 0; pass < Math.max(1, repeats); pass += 1) {
    let state = createDecisionState();
    const started = performance.now();
    for (const frame of frames) {
      state = evaluateFrame(state, frame, DEFAULT_DECISION_OPTIONS).state;
    }
    const elapsed = performance.now() - started;
    // Read the result so nothing can be optimised away as dead.
    if (state.incidents.size < 0) throw new Error('unreachable');
    fastest = Math.min(fastest, elapsed);
  }
  return fastest;
}

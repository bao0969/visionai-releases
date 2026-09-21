import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyCollectionPolicy,
  createPolicyState,
  dedupIdentityKey,
  storageDedupKey,
  DEFAULT_POLICY_OPTIONS,
  type PolicyState,
} from './collection-policy.ts';
import type { CandidateReason } from './candidate.ts';

const IDENTITY = { cameraId: 'camera-1', model: 'knife', label: 'knife', trackId: 7 };
const REASONS: readonly CandidateReason[] = ['near_threshold'];

function attempt(state: PolicyState, now: number, overrides: Partial<{
  reasons: readonly CandidateReason[];
  confidence: number;
  identity: typeof IDENTITY;
}> = {}, options = {}) {
  return applyCollectionPolicy(state, {
    identity: overrides.identity ?? IDENTITY,
    reasons: overrides.reasons ?? REASONS,
    confidence: overrides.confidence ?? 0.5,
    now,
  }, options);
}

test('one long incident produces a handful of samples, not one per frame', () => {
  // Thirty seconds of a person holding a phone at 10 fps: 300 selected frames.
  let state = createPolicyState();
  let collected = 0;
  for (let frame = 0; frame < 300; frame += 1) {
    const applied = attempt(state, frame * 100);
    state = applied.state;
    if (applied.decision.collect) collected += 1;
  }
  // Bounded by the per-key cap, not by the frame rate. This is the whole point
  // of the module: without it this number is 300.
  assert.ok(collected <= DEFAULT_POLICY_OPTIONS.maxSamplesPerKey, `collected ${collected}`);
  assert.ok(collected >= 1, 'an incident must produce at least one sample');
});

test('the first sample for a key is always collected', () => {
  const applied = attempt(createPolicyState(), 1_000);
  assert.equal(applied.decision.collect, true);
  assert.equal(applied.decision.suppressedBy, null);
  assert.equal(applied.decision.escape, null);
});

test('a repeat inside the cooldown is suppressed, and allowed once it elapses', () => {
  let state = createPolicyState();
  state = attempt(state, 0).state;

  const early = attempt(state, DEFAULT_POLICY_OPTIONS.cooldownMs - 1);
  assert.equal(early.decision.collect, false);
  assert.equal(early.decision.suppressedBy, 'cooldown');

  const later = attempt(state, DEFAULT_POLICY_OPTIONS.cooldownMs + 1);
  assert.equal(later.decision.collect, true);
});

test('a reason the key has not produced before escapes the cooldown', () => {
  let state = createPolicyState();
  state = attempt(state, 0).state;
  const escaped = attempt(state, 5_000, { reasons: ['occluded_object'] });
  assert.equal(escaped.decision.collect, true);
  assert.equal(escaped.decision.escape, 'new_reason');

  // ...but only the first time. Once seen, that reason is no longer new.
  const again = applyCollectionPolicy(escaped.state, {
    identity: IDENTITY, reasons: ['occluded_object'], confidence: 0.5, now: 9_000,
  });
  assert.equal(again.decision.collect, false);
  assert.equal(again.decision.suppressedBy, 'cooldown');
});

test('a large confidence move escapes the cooldown', () => {
  let state = createPolicyState();
  state = attempt(state, 0, { confidence: 0.30 }).state;

  const small = attempt(state, 5_000, { confidence: 0.35 });
  assert.equal(small.decision.collect, false);

  const large = attempt(state, 5_000, { confidence: 0.80 });
  assert.equal(large.decision.collect, true);
  assert.equal(large.decision.escape, 'confidence_shift');
});

test('an escape still respects the minimum interval', () => {
  // A detector flickering between reasons must not collect every frame through
  // the cooldown's own exception.
  let state = createPolicyState();
  state = attempt(state, 0).state;
  let collected = 0;
  const reasons: CandidateReason[] = ['occluded_object', 'small_object', 'poor_lighting', 'low_confidence'];
  for (let frame = 1; frame <= 20; frame += 1) {
    const applied = attempt(state, frame * 100, { reasons: [reasons[frame % reasons.length]] });
    state = applied.state;
    if (applied.decision.collect) collected += 1;
  }
  // Twenty frames inside two seconds, each with a novel reason, and the floor
  // holds: nothing gets through under minimumIntervalMs.
  assert.equal(collected, 0);
});

test('the per-key cap holds even when every attempt is outside the cooldown', () => {
  let state = createPolicyState();
  let collected = 0;
  for (let index = 0; index < 20; index += 1) {
    const applied = attempt(state, index * (DEFAULT_POLICY_OPTIONS.cooldownMs + 1_000));
    state = applied.state;
    if (applied.decision.collect) collected += 1;
  }
  // The window rolls, so the cap is not a lifetime limit — but no burst inside
  // one window may exceed it.
  assert.ok(collected > DEFAULT_POLICY_OPTIONS.maxSamplesPerKey, 'a rolling window must eventually allow more');

  let windowState = createPolicyState();
  let windowCollected = 0;
  for (let index = 0; index < 20; index += 1) {
    const applied = attempt(windowState, index * 4_000);
    windowState = applied.state;
    if (applied.decision.collect) windowCollected += 1;
  }
  assert.equal(windowCollected, DEFAULT_POLICY_OPTIONS.maxSamplesPerKey);
});

test('the global cap bounds a scene with many distinct keys', () => {
  let state = createPolicyState();
  let collected = 0;
  // 200 different tracks, each seen once: no per-key cap applies to any of them.
  for (let track = 0; track < 200; track += 1) {
    const applied = attempt(state, track * 10, { identity: { ...IDENTITY, trackId: track } });
    state = applied.state;
    if (applied.decision.collect) collected += 1;
  }
  assert.equal(collected, DEFAULT_POLICY_OPTIONS.maxSamplesPerWindow);
});

test('different tracks, labels, models and cameras are different keys', () => {
  const base = dedupIdentityKey(IDENTITY);
  assert.notEqual(base, dedupIdentityKey({ ...IDENTITY, trackId: 8 }));
  assert.notEqual(base, dedupIdentityKey({ ...IDENTITY, label: 'phone' }));
  assert.notEqual(base, dedupIdentityKey({ ...IDENTITY, model: 'phone' }));
  assert.notEqual(base, dedupIdentityKey({ ...IDENTITY, cameraId: 'camera-2' }));
  // Case and surrounding whitespace are not identity.
  assert.equal(base, dedupIdentityKey({ ...IDENTITY, label: ' KNIFE ' }));
});

test('an untracked prediction falls back to its evidence key, then to the scene', () => {
  const withEvidence = dedupIdentityKey({ cameraId: 'c', model: 'm', label: 'l', trackId: null, evidenceKey: 'zone-a' });
  const withOther = dedupIdentityKey({ cameraId: 'c', model: 'm', label: 'l', trackId: null, evidenceKey: 'zone-b' });
  const scene = dedupIdentityKey({ cameraId: 'c', model: 'm', label: 'l', trackId: null });
  assert.notEqual(withEvidence, withOther);
  assert.notEqual(withEvidence, scene);
  assert.ok(scene.endsWith('|scene'));
  // Null is a real value (a scene-level prediction belongs to no track) and is
  // not treated as "unknown track".
  assert.equal(scene, dedupIdentityKey({ cameraId: 'c', model: 'm', label: 'l' }));
});

test('two instances derive the same storage key for the same moment', () => {
  const a = storageDedupKey(IDENTITY, 1_000_000);
  const b = storageDedupKey(IDENTITY, 1_000_500);
  assert.equal(a, b, 'the same bucket must produce one key so the unique index can merge the writes');
  assert.notEqual(a, storageDedupKey(IDENTITY, 1_000_000 + DEFAULT_POLICY_OPTIONS.cooldownMs * 2));
});

test('tracked keys are bounded so a long session cannot grow without limit', () => {
  let state = createPolicyState();
  for (let track = 0; track < 500; track += 1) {
    state = attempt(state, track * 10_000, { identity: { ...IDENTITY, trackId: track } }).state;
  }
  assert.ok(state.keys.size <= DEFAULT_POLICY_OPTIONS.maxTrackedKeys, `kept ${state.keys.size} keys`);
});

test('a suppressed attempt does not advance the cooldown', () => {
  let state = createPolicyState();
  state = attempt(state, 0).state;
  // Attempt repeatedly inside the cooldown; none of them may count as the last
  // accepted sample, or the cooldown would never expire.
  for (let index = 1; index < 10; index += 1) state = attempt(state, index * 1_000).state;
  const after = attempt(state, DEFAULT_POLICY_OPTIONS.cooldownMs + 1);
  assert.equal(after.decision.collect, true);
});

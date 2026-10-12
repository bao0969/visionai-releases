/**
 * Phone boxes tied to the exact frame they were seen on, for telling a knife
 * from a phone the knife worker scored up to 1.5 s ago.
 *
 * The knife worker answers about an older frame than the one on screen now, so
 * the phones used to suppress its candidates must be the phones of *that*
 * frame, not every phone box seen since. Phones are offered on the main
 * detection loop's own clock, and the knife worker echoes back the exact
 * `captureTime` it was given when it was offered a frame — so a batch keyed by
 * that same capture time and run generation is an exact match, never a guess
 * from a window of recent boxes. A phone that moved into frame after the
 * knife's frame, or one from a previous camera run, is never used to drop a
 * knife seen before it arrived.
 */

import type { Detection } from './vision-base.ts';
import { KNIFE_RESULT_MAX_AGE_MS } from './knife-worker-policy.ts';

export type PhoneFrameBatch = Readonly<{
  captureTimeMs: number;
  generation: number;
  phones: readonly Detection[];
}>;

export type PhoneFrameEvidenceState = Readonly<{
  batches: readonly PhoneFrameBatch[];
}>;

export function createPhoneFrameEvidenceState(): PhoneFrameEvidenceState {
  return { batches: [] };
}

/** Record one frame's phone boxes. Batches older than the window, or stamped
 * with a capture time at or after this one (a clock that moved backwards, or
 * the same tick read twice), are dropped rather than kept as stale evidence. */
export function recordPhoneFrame(
  state: PhoneFrameEvidenceState,
  batch: Readonly<{ captureTimeMs: number; generation: number; phones: readonly Detection[] }>,
): PhoneFrameEvidenceState {
  const latest = state.batches.at(-1);
  if (!Number.isFinite(batch.captureTimeMs)) return createPhoneFrameEvidenceState();
  // A rewind starts a new timeline: even older batches below the new time
  // belong to the previous timeline and must not survive a coincidental match.
  const rewound = latest?.generation === batch.generation
    && batch.captureTimeMs < latest.captureTimeMs;
  const kept = rewound ? [] : state.batches.filter((item) => item.generation === batch.generation
    && item.captureTimeMs < batch.captureTimeMs
    && batch.captureTimeMs - item.captureTimeMs <= KNIFE_RESULT_MAX_AGE_MS);
  return { batches: [...kept, batch] };
}

/** The phones of the exact frame a knife scan was made on. Empty when that
 * frame's batch already aged out, belongs to a different camera run, or was
 * never recorded — never another frame's phones. */
export function phonesForKnifeScan(
  state: PhoneFrameEvidenceState,
  knifeScan: Readonly<{ captureTimeMs: number; generation: number }>,
): readonly Detection[] {
  const match = state.batches.find((item) => item.generation === knifeScan.generation
    && item.captureTimeMs === knifeScan.captureTimeMs);
  return match?.phones ?? [];
}

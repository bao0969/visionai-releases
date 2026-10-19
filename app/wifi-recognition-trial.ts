import type { MonitorSnapshot } from '../lib/wifi-sensing/monitor.ts';
import { parseWifiProtocolLine, type CsiPacket } from './wifi-sensing-protocol.ts';

export type RoomTruth = 'empty' | 'still' | 'walking' | 'background';
export type TruthMark = { at: number; truth: RoomTruth | 'unknown' };
export type TrialObservation = Pick<MonitorSnapshot, 'updatedAt' | 'sensedAt' | 'state' | 'presence' | 'motion' | 'calibrated' | 'emptyReferenceAt'>;
export type RecognitionTrial = {
  version: 1; device: string; startedAt: number; endedAt: number | null;
  truthSource: 'operator'; marks: TruthMark[]; observations: TrialObservation[];
  batches: { id: number; receivedAt: number; lines: string[] }[];
};

const SETTLE_MS = 10_000;
/** Holding occupancy for two minutes cannot prove stationary-person detection. */
export const STILL_PROOF_WAIT_MS = 130_000;

export function trialSignalQuality(trial: RecognitionTrial) {
  let previous: CsiPacket | null = null;
  let reports = 0, observedMs = 0, spanMs = 0, longestGapMs = 0;
  // A retried post repeats reports already counted, possibly after newer ones.
  const seen = new Set<string>();
  for (const batch of trial.batches) for (const line of batch.lines) {
    const parsed = parseWifiProtocolLine(line);
    if (parsed.kind !== 'packet' || parsed.packet.type !== 'csi_features') continue;
    const packet = parsed.packet;
    const key = `${packet.boot ?? ''}:${packet.seq}:${packet.timeMs}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (previous && packet.boot === previous.boot && packet.seq <= previous.seq && packet.timeMs >= previous.timeMs) continue;
    reports++;
    if (previous && packet.boot === previous.boot && packet.seq > previous.seq && packet.timeMs > previous.timeMs) {
      const step = packet.timeMs - previous.timeMs;
      spanMs += step;
      if (step <= 1500) observedMs += step;
      else longestGapMs = Math.max(longestGapMs, step);
    }
    previous = packet;
  }
  return { reports, longestGapMs, coverage: spanMs > 0 ? observedMs / spanMs : null };
}

/** Point-sample agreement, not frame accuracy or a calibrated probability. No missing time is scored as empty. */
export function scoreRecognitionTrial(trial: RecognitionTrial) {
  const byTruth = {
    empty: { samples: 0, positive: 0 }, still: { samples: 0, positive: 0 }, walking: { samples: 0, positive: 0 },
    background: { samples: 0, positive: 0 },
  };
  const seen = new Set<number>();
  let unusable = 0;
  for (const item of trial.observations) {
    const at = item.sensedAt;
    if (at === null || seen.has(at) || at < trial.startedAt || (trial.endedAt !== null && at > trial.endedAt)) continue;
    seen.add(at);
    const mark = [...trial.marks].reverse().find(m => m.at <= at);
    if (!mark || mark.truth === 'unknown' || at - mark.at < (mark.truth === 'still' ? STILL_PROOF_WAIT_MS : SETTLE_MS)) continue;
    if (!item.calibrated || item.state === 'SIGNAL LOST' || !['NO PRESENCE', 'PRESENCE', 'MOTION', 'HIGH MOTION'].includes(item.state ?? '')) {
      unusable++;
      continue;
    }
    const bucket = byTruth[mark.truth];
    bucket.samples++;
    if (mark.truth === 'walking' || mark.truth === 'background'
      ? item.state === 'MOTION' || item.state === 'HIGH MOTION' : item.presence) bucket.positive++;
  }
  const rate = (bucket: { samples: number; positive: number }) => bucket.samples ? bucket.positive / bucket.samples : null;
  const falsePresence = rate(byTruth.empty);
  const stillRecall = rate(byTruth.still);
  const walkingRecall = rate(byTruth.walking);
  // The trial is a development diagnostic, never a release/qualification gate.
  return { byTruth, falsePresence, stillRecall, walkingRecall, unusable,
    backgroundMotion: rate(byTruth.background), stationaryPersonIsolated: false,
    signal: trialSignalQuality(trial),
    complete: byTruth.empty.samples >= 15 && byTruth.still.samples >= 15 && byTruth.walking.samples >= 15,
    cameraAccuracyVerified: false, independentValidation: false };
}

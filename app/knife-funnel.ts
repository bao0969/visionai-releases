/**
 * Where a knife was lost, scan by scan.
 *
 * A held knife has to pass four gates before it becomes an alert: the model's
 * threshold, the same box again within three scans, the geometry that ties it
 * to a tracked person's reach, and the hold timer. The dashboard used to show
 * only the result of all four, so a missed knife said nothing about which gate
 * dropped it — and "the model never saw it" needs new data while "the
 * confirmation dropped it" needs a rule change. This counts each gate once per
 * worker scan (not per read of the newest scan), for the current camera run.
 */

export type KnifeScanStage =
  /** Nothing at or above the model threshold. */
  | 'none'
  /** Found by this scan, not yet seen in the same place by a recent one. */
  | 'unconfirmed'
  /** Confirmed across scans, but not in a tracked person's reach. */
  | 'not-held'
  /** Confirmed and attached to a person: the hold timer is running. */
  | 'held';

export type KnifeFunnelState = Readonly<{
  frameId: number | null;
  scans: number;
  /** Scans with at least one box at or above threshold. */
  candidates: number;
  confirmed: number;
  held: number;
  /** Highest score of the run, below threshold included. */
  bestScore: number;
  last: Readonly<{ stage: KnifeScanStage; maxScore: number; regions: number }> | null;
}>;

export function createKnifeFunnel(): KnifeFunnelState {
  return { frameId: null, scans: 0, candidates: 0, confirmed: 0, held: 0, bestScore: 0, last: null };
}

export function knifeScanStage(counts: Readonly<{ candidates: number; confirmed: number; held: number }>): KnifeScanStage {
  if (counts.held > 0) return 'held';
  if (counts.confirmed > 0) return 'not-held';
  if (counts.candidates > 0) return 'unconfirmed';
  return 'none';
}

export function recordKnifeScan(
  state: KnifeFunnelState,
  scan: Readonly<{
    frameId: number;
    maxScore: number;
    regions: number;
    /** Boxes at or above threshold in this scan. */
    candidates: number;
    /** Of those, confirmed across scans. */
    confirmed: number;
    /** Of those, attached to a tracked person as held. */
    held: number;
  }>,
): KnifeFunnelState {
  // The detection loop reads the newest scan every ~90ms; a scan is one event.
  if (scan.frameId === state.frameId) return state;
  return {
    frameId: scan.frameId,
    scans: state.scans + 1,
    candidates: state.candidates + (scan.candidates > 0 ? 1 : 0),
    confirmed: state.confirmed + (scan.confirmed > 0 ? 1 : 0),
    held: state.held + (scan.held > 0 ? 1 : 0),
    bestScore: Math.max(state.bestScore, scan.maxScore),
    last: { stage: knifeScanStage(scan), maxScore: scan.maxScore, regions: scan.regions },
  };
}

const STAGE_LABEL: Record<KnifeScanStage, string> = {
  none: 'không thấy',
  unconfirmed: 'thấy, chờ lần quét sau',
  'not-held': 'đã xác nhận, chưa gắn với người',
  held: 'đang cầm, chờ đủ thời gian',
};

/** The last scan, for the knife row: what the detector just did. */
export function describeLastKnifeScan(state: KnifeFunnelState): string | null {
  if (!state.last) return null;
  const where = state.last.regions > 1 ? `${state.last.regions} vùng` : '1 vùng';
  return `lần quét cuối: ${STAGE_LABEL[state.last.stage]} (điểm ${state.last.maxScore.toFixed(2)}, ${where})`;
}

/** The whole run, for the diagnostics line: how far knives got. */
export function describeKnifeFunnel(state: KnifeFunnelState): string {
  if (!state.scans) return 'chưa quét';
  return `quét ${state.scans} → có ứng viên ${state.candidates} → qua 2/3 lần quét ${state.confirmed}`
    + ` → gắn người ${state.held} · điểm cao nhất ${state.bestScore.toFixed(2)}`;
}

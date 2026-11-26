/**
 * "Check on this person" prompt for falls behind furniture: a person who was
 * standing disappears completely, away from the frame edge, and nothing of them
 * shows up again near that place for a few seconds.
 *
 * RESEARCH ONLY: nothing in the app imports this module. It is a soft prompt,
 * not a fall alarm. With a multi-person tracker on held-out clips
 * (reports/fall-occlusion-20261126.md, stress test): without the "going down"
 * condition it prompted 14/56 and 22/56 hidden falls but also 30 of 312
 * unoccluded validation clips (people walking behind cars or entering them
 * outdoors) and 3-6/62 occluded non-falls. With it (minDropShare 0.1, the
 * default) it prompts 8/56 and 7/56 hidden falls, 2/312 unoccluded clips and 1-3/62
 * occluded non-falls. It is a "check now" cue for indoor cameras, not a detector.
 *
 * Input per sample (detector rate, ideally 5-10 Hz): the box the app's own
 * tracker gives this person (null when it has none) and every person box the
 * detector found. Port of check_prompt_exp.prompt; parity in
 * lib/ai/out-of-sight-check.test.ts (tests/fixtures/out-of-sight-parity.json).
 */

export type Box = readonly [number, number, number, number];
export type DetectorBox = readonly [number, number, number, number, number];

export type OutOfSightOptions = Readonly<{
  waitS: number;
  lookbackS: number;
  /** The last box must be at least this share of the tallest box of the lookback (standing). */
  tallShare: number;
  /** Ignore a person who leaves through the left/right frame edge. */
  edgeShare: number;
  /** A detector box whose centre is within this many last-box widths cancels the prompt. */
  nearWidths: number;
  minScore: number;
  /** "Going down": the top edge must have moved down by at least this share of the
   * standing height in the second before the loss. 0 turns it off. */
  minDropShare: number;
}>;

export const OUT_OF_SIGHT_DEFAULTS: OutOfSightOptions = {
  waitS: 3, lookbackS: 4, tallShare: 0.75, edgeShare: 0.03, nearWidths: 1.5, minScore: 0.35, minDropShare: 0.1,
};

type Pending = { lostAfter: number; centre: number; width: number; seen: boolean };

/** One monitor per tracked person. */
export class OutOfSightCheck {
  private readonly frameWidth: number;
  private readonly options: OutOfSightOptions;
  private history: { t: number; box: Box | null }[] = [];
  private pending: Pending[] = [];
  private fired = false;

  constructor(frameWidth: number, options: Partial<OutOfSightOptions> = {}) {
    this.frameWidth = frameWidth;
    this.options = { ...OUT_OF_SIGHT_DEFAULTS, ...options };
  }

  /** Feed one sample; returns the prompt time (seconds) when a prompt is due, else null. */
  push(t: number, track: Box | null, detections: readonly DetectorBox[]): number | null {
    const { waitS, lookbackS, tallShare, edgeShare, nearWidths, minScore, minDropShare } = this.options;
    const previous = this.history[this.history.length - 1];
    if (previous?.box && !track) {
      // The person was visible at `previous` and is gone now.
      const j = previous;
      const h = (b: Box) => b[3] - b[1];
      let tallest = -Infinity;
      for (const entry of this.history) {
        if (entry.box && j.t - entry.t <= lookbackS) tallest = Math.max(tallest, h(entry.box));
      }
      const box = j.box!;
      const wentDown = minDropShare <= 0 || this.history.some((entry) => entry.box && j.t - entry.t > 0 && j.t - entry.t <= 1
        && (box[1] - entry.box[1]) / tallest >= minDropShare);
      if (wentDown && h(box) >= tallShare * tallest && box[0] >= edgeShare * this.frameWidth && box[2] <= (1 - edgeShare) * this.frameWidth) {
        this.pending.push({ lostAfter: j.t, centre: (box[0] + box[2]) / 2, width: box[2] - box[0], seen: false });
      }
    }
    this.history.push({ t, box: track });
    while (this.history.length > 1 && t - this.history[0].t > lookbackS + waitS + 1) this.history.shift();

    let due: number | null = null;
    for (const p of this.pending) {
      if (t - p.lostAfter <= waitS && detections.some((d) => d[4] >= minScore && Math.abs((d[0] + d[2]) / 2 - p.centre) <= nearWidths * p.width)) {
        p.seen = true;
      }
    }
    const decided = this.pending.filter((p) => t - p.lostAfter >= waitS);
    for (const p of decided) {
      if (!p.seen && !this.fired && due === null) due = p.lostAfter + waitS;
    }
    this.pending = this.pending.filter((p) => t - p.lostAfter < waitS);
    if (due !== null) this.fired = true;
    return due;
  }

  /** The person is visible and standing again: allow a new prompt. */
  rearm(): void { this.fired = false; this.pending = []; }
}

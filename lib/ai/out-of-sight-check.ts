/**
 * "Check on this person" display cue for falls behind furniture: a person seen
 * standing goes down and disappears completely, away from the frame edge, and
 * nothing of them shows up again near that place for a few seconds.
 *
 * RESEARCH ONLY: nothing in the app imports this module. It is a "needs a check"
 * display, never an alarm. Measured on held-out public clips by group in
 * reports/fall-occlusion-20261126.md (lost-track cross-check). Reference and
 * parity: training/experiments/fall_occlusion_20261126/lost_track.py (OutOfSight),
 * lib/ai/out-of-sight-check.test.ts, tests/fixtures/out-of-sight-parity.json.
 *
 * Input per sample (detector rate, ideally 5-10 Hz): the box the app's own
 * tracker gives this person (null when it has none) and every person box the
 * detector found.
 * - A gap between samples longer than maxGapS (camera stall, reconnect) clears
 *   everything: a loss that was not observed never prompts.
 * - A candidate needs standing evidence in the lookback (tall aspect, or walking
 *   sideways), a drop of the top edge in the second before, a box at least
 *   tallShare of the tallest, and no frame-edge exit.
 * - The person's own track, or any detection near the place, at any sample up to
 *   and including the deciding one, cancels the prompt.
 */

export type Box = readonly [number, number, number, number];
export type DetectorBox = readonly [number, number, number, number, number];
export type StandingEvidence = 'aspect' | 'walk' | 'either' | 'none';

export type OutOfSightOptions = Readonly<{
  waitS: number;
  lookbackS: number;
  tallShare: number;
  edgeShare: number;
  nearWidths: number;
  minScore: number;
  /** "Going down": the top edge moved down >= this share of the standing height in the second before the loss. 0 turns it off. */
  minDropShare: number;
  /** Standing evidence: a box with height / width at least this. */
  standAspect: number;
  /** Standing evidence: the box centre moved sideways at least this many widths in the last 3 s. */
  standWalk: number;
  standing: StandingEvidence;
  /** Longer gaps between samples are a camera interruption. */
  maxGapS: number;
}>;

export const OUT_OF_SIGHT_DEFAULTS: OutOfSightOptions = {
  waitS: 3, lookbackS: 4, tallShare: 0.75, edgeShare: 0.03, nearWidths: 1.5, minScore: 0.35,
  minDropShare: 0.1, standAspect: 2.4, standWalk: 0.5, standing: 'either', maxGapS: 1,
};

type Pending = { lost: number; centre: number; width: number; seen: boolean };
type Entry = { t: number; box: Box | null };

/** One monitor per tracked person. */
export class OutOfSightCheck {
  private readonly frameWidth: number;
  private readonly options: OutOfSightOptions;
  private history: Entry[] = [];
  private pending: Pending[] = [];
  private fired = false;
  private lastT: number | null = null;

  constructor(frameWidth: number, options: Partial<OutOfSightOptions> = {}) {
    this.frameWidth = frameWidth;
    this.options = { ...OUT_OF_SIGHT_DEFAULTS, ...options };
  }

  private standing(look: readonly { t: number; box: Box }[]): boolean {
    const { standAspect, standWalk, standing } = this.options;
    const aspect = look.some(({ box }) => (box[3] - box[1]) / Math.max(box[2] - box[0], 1) >= standAspect);
    const end = look[look.length - 1].t;
    const recent = look.filter(({ t }) => end - t <= 3);
    const centres = recent.map(({ box }) => (box[0] + box[2]) / 2);
    const width = Math.max(...recent.map(({ box }) => box[2] - box[0]));
    const walk = Math.max(...centres) - Math.min(...centres) >= standWalk * width;
    return standing === 'aspect' ? aspect : standing === 'walk' ? walk : standing === 'either' ? aspect || walk : true;
  }

  /** Feed one sample; returns the prompt time (seconds) when a check is due, else null. */
  push(t: number, track: Box | null, detections: readonly DetectorBox[]): number | null {
    const o = this.options;
    if (this.lastT !== null && t - this.lastT > o.maxGapS) {
      this.history = [];
      this.pending = [];
    }
    const prev = this.history[this.history.length - 1];
    if (prev && prev.box && !track) {
      const jt = prev.t, jb = prev.box;
      const look = this.history.filter((e): e is { t: number; box: Box } => e.box !== null && jt - e.t <= o.lookbackS);
      const tallest = Math.max(...look.map(({ box }) => box[3] - box[1]));
      const down = o.minDropShare <= 0 || look.some(({ t: et, box }) => jt - et > 0 && jt - et <= 1 && (jb[1] - box[1]) / tallest >= o.minDropShare);
      if (this.standing(look) && down && jb[3] - jb[1] >= o.tallShare * tallest
        && jb[0] >= o.edgeShare * this.frameWidth && jb[2] <= (1 - o.edgeShare) * this.frameWidth) {
        this.pending.push({ lost: jt, centre: (jb[0] + jb[2]) / 2, width: jb[2] - jb[0], seen: false });
      }
    }
    this.history.push({ t, box: track });
    while (this.history.length > 1 && t - this.history[0].t > o.lookbackS + o.waitS + 1) this.history.shift();
    this.lastT = t;

    let due: number | null = null;
    for (const p of this.pending) {
      if (track || detections.some((d) => d[4] >= o.minScore && Math.abs((d[0] + d[2]) / 2 - p.centre) <= o.nearWidths * p.width)) p.seen = true;
    }
    for (const p of this.pending) {
      if (t - p.lost >= o.waitS && !p.seen && !this.fired && due === null) due = p.lost + o.waitS;
    }
    this.pending = this.pending.filter((p) => t - p.lost < o.waitS);
    if (due !== null) this.fired = true;
    return due;
  }

  /** The person is visible and standing again: allow a new prompt. */
  rearm(): void { this.fired = false; this.pending = []; }
}

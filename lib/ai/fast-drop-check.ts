/**
 * Box-only "may have fallen, check this person" hint for a person who stays in view.
 *
 * Rule (fast box drop, as Codex specified it; thresholds unchanged):
 *  - standing: at least 3 samples of the person within 0.7 s whose box is taller
 *    than 1.55 x its width;
 *  - descent: within 1.5 s of the last standing sample, a box whose top dropped at
 *    least 40% of the standing height, whose bottom stayed within 20% of it, and
 *    whose width/height grew at least 19%; the person's box is merged with exactly
 *    one other detection overlapping it horizontally (a split body), and the sample
 *    is skipped when two or more overlap;
 *  - confirmation: a second such low box at least 0.2 s (at most 1 s) after the first.
 * Second signal (research branch, T locked on development clips): the person stays
 * low for 2 s after the confirmation (the box top stays at least 30% of the standing
 * height below the standing top, or the person is not seen; no upright box near the
 * standing height comes back). The hint appears at confirmation + 2 s.
 *
 * Measured on public clips, never on the owner's camera (reports on the
 * claude/optimistic-pascal-e6fk3v branch, reports/fall-eviora-20261126.md):
 * EVIORA-HAR real falls behind a chair 30-31/45 within 3 s at 5-10 Hz, in full
 * view 8-10/45; 0/60 walking and lying down on purpose, 2/30 stand-to-sit; public
 * validation non-falls 11/312 at 10 Hz, including 3/4 kneels and 2/4 pick-ups.
 * It is a display-only "needs a check" hint: never an alarm, never delivered.
 *
 * Box cues need 5-10 samples a second (at 1 Hz nothing works), so the check
 * holds off while the median sample interval is above `maxIntervalS`, and a camera
 * gap longer than `maxGapS` clears every track.
 *
 * Python reference: training/experiments/fall_eviora_20261126/fastbox_persist_exp.py
 * on the research branch; parity fixture tests/fixtures/fast-drop-parity.json.
 */

export type Box = readonly [x1: number, y1: number, x2: number, y2: number];
export type ScoredBox = readonly [x1: number, y1: number, x2: number, y2: number, score: number];

export type FastDropOptions = Readonly<{
  standRatio: number;
  standCount: number;
  standWindowS: number;
  drop: number;
  bottom: number;
  widen: number;
  confirmMinS: number;
  confirmMaxS: number;
  descentWindowS: number;
  stayLowS: number;
  stillLow: number;
  minScore: number;
  /** Hold off while the median interval between samples is longer than this. */
  maxIntervalS: number;
  /** A camera gap longer than this clears every track. */
  maxGapS: number;
  /** One hint per person at most this often. */
  cooldownS: number;
}>;

export const FAST_DROP_DEFAULTS: FastDropOptions = Object.freeze({
  standRatio: 1.55,
  standCount: 3,
  standWindowS: 0.7,
  drop: 0.4,
  bottom: 0.2,
  widen: 0.19,
  confirmMinS: 0.2,
  confirmMaxS: 1.0,
  descentWindowS: 1.5,
  stayLowS: 2.0,
  stillLow: 0.3,
  minScore: 0.35,
  maxIntervalS: 0.22,
  maxGapS: 1.0,
  cooldownS: 10,
});

export type FastDropHint = Readonly<{ trackId: number; t: number; confirmedAt: number }>;
export type FastDropStatus = 'waiting' | 'checking' | 'too_slow';

type Sample = { t: number; box: Box; merged: Box | null };
type Candidate = { tc: number; standing: Box };
type TrackState = { samples: Sample[]; pending: Candidate[]; seen: Set<string>; lastHint: number | null };

const HISTORY_S = 6;

function closeTo(a: readonly number[], b: readonly number[]): boolean {
  // numpy.allclose defaults, as in the reference
  for (let k = 0; k < 4; k += 1) if (Math.abs(a[k] - b[k]) > 1e-8 + 1e-5 * Math.abs(b[k])) return false;
  return true;
}

/** The person's box joined with exactly one horizontally overlapping detection; null when two or more overlap. */
export function mergeFragments(box: Box, others: readonly Box[]): Box | null {
  const over = others.filter((d) => Math.min(box[2], d[2]) - Math.max(box[0], d[0]) > 0);
  if (over.length >= 2) return null;
  if (over.length === 1) {
    const d = over[0];
    return [Math.min(box[0], d[0]), Math.min(box[1], d[1]), Math.max(box[2], d[2]), Math.max(box[3], d[3])];
  }
  return box;
}

export class FastDropCheck {
  readonly options: FastDropOptions;
  private readonly tracks = new Map<number, TrackState>();
  private frameTimes: number[] = [];
  private lastT: number | null = null;

  constructor(options: Partial<FastDropOptions> = {}) {
    this.options = { ...FAST_DROP_DEFAULTS, ...options };
  }

  /** Median interval between recent samples, seconds (0 until there are two). */
  medianIntervalS(): number {
    const gaps = this.frameTimes.slice(1).map((t, i) => t - this.frameTimes[i]).sort((a, b) => a - b);
    return gaps.length ? gaps[Math.floor((gaps.length - 1) / 2)] : 0;
  }

  status(): FastDropStatus {
    if (this.frameTimes.length < 5) return 'waiting';
    return this.medianIntervalS() > this.options.maxIntervalS ? 'too_slow' : 'checking';
  }

  reset(): void {
    this.tracks.clear();
    this.frameTimes = [];
    this.lastT = null;
  }

  /**
   * One frame: t in seconds, the tracked people (trackId and box) and every person
   * detection of the frame with its score. Returns the hints that became due.
   */
  push(t: number, people: ReadonlyArray<Readonly<{ trackId: number; box: Box }>>, detections: readonly ScoredBox[]): FastDropHint[] {
    const o = this.options;
    if (this.lastT !== null && (t - this.lastT > o.maxGapS || t < this.lastT)) this.reset();
    this.lastT = t;
    this.frameTimes.push(t);
    while (this.frameTimes.length > 2 && t - this.frameTimes[0] > 3) this.frameTimes.shift();
    const slow = this.status() === 'too_slow';
    const strong = detections.filter((d) => d[4] >= o.minScore).map((d) => [d[0], d[1], d[2], d[3]] as Box);
    const hints: FastDropHint[] = [];

    for (const person of people) {
      let state = this.tracks.get(person.trackId);
      if (!state) {
        state = { samples: [], pending: [], seen: new Set(), lastHint: null };
        this.tracks.set(person.trackId, state);
      }
      const box = person.box;
      state.samples.push({ t, box, merged: mergeFragments(box, strong.filter((d) => !closeTo(d, box))) });
      while (state.samples.length && t - state.samples[0].t > HISTORY_S) state.samples.shift();
      if (!slow) this.findCandidates(state);
    }

    for (const [trackId, state] of this.tracks) {
      const due = state.pending.filter((c) => t >= c.tc + o.stayLowS - 1e-9);
      if (!due.length) continue;
      state.pending = state.pending.filter((c) => t < c.tc + o.stayLowS - 1e-9);
      const passed = due.filter((c) => this.staysLow(state, c)).sort((a, b) => a.tc - b.tc);
      const hintAt = passed.length ? passed[0].tc + o.stayLowS : null;
      if (hintAt !== null && (state.lastHint === null || hintAt - state.lastHint >= o.cooldownS)) {
        state.lastHint = hintAt;
        hints.push({ trackId, t: hintAt, confirmedAt: passed[0].tc });
      }
    }
    for (const [trackId, state] of this.tracks) {
      if (!state.samples.length || t - state.samples[state.samples.length - 1].t > HISTORY_S) {
        if (!state.pending.length) this.tracks.delete(trackId);
      }
    }
    return hints;
  }

  private findCandidates(state: TrackState): void {
    const o = this.options;
    const s = state.samples;
    const standing = s.map((x, i) => [x, i] as const).filter(([x]) => (x.box[3] - x.box[1]) > o.standRatio * (x.box[2] - x.box[0]));
    for (let k = 0; k < standing.length; k += 1) {
      const [last, lastIndex] = standing[k];
      let run = 0;
      for (let j = 0; j <= k; j += 1) if (last.t - standing[j][0].t <= o.standWindowS) run += 1;
      if (run < o.standCount) continue;
      const st = last.box;
      const hs = st[3] - st[1];
      const ws = st[2] - st[0];
      let firstLow: number | null = null;
      for (let i = lastIndex + 1; i < s.length; i += 1) {
        const x = s[i];
        if (firstLow === null && x.t - last.t > o.descentWindowS) break;
        if (firstLow !== null && x.t - firstLow > o.confirmMaxS) break;
        const b = x.merged;
        if (b === null) continue;
        const h = b[3] - b[1];
        const w = b[2] - b[0];
        const low = (b[1] - st[1]) >= o.drop * hs && Math.abs(b[3] - st[3]) <= o.bottom * hs
          && (w / Math.max(h, 1)) >= (1 + o.widen) * (ws / Math.max(hs, 1));
        if (!low) continue;
        if (firstLow === null) firstLow = x.t;
        else if (x.t - firstLow >= o.confirmMinS) {
          const key = `${x.t}|${st.join(',')}`;
          if (!state.seen.has(key)) {
            state.seen.add(key);
            state.pending.push({ tc: x.t, standing: st });
          }
          break;
        }
      }
    }
    if (state.seen.size > 500) state.seen = new Set([...state.seen].slice(-200));
  }

  private staysLow(state: TrackState, c: Candidate): boolean {
    const o = this.options;
    const hs = c.standing[3] - c.standing[1];
    for (const x of state.samples) {
      if (!(x.t > c.tc && x.t <= c.tc + o.stayLowS + 1e-9)) continue;
      const b = x.box;
      if (b[1] - c.standing[1] < o.stillLow * hs) return false;
      if ((b[3] - b[1]) > o.standRatio * (b[2] - b[0]) && b[1] - c.standing[1] < 0.5 * hs) return false;
    }
    return true;
  }
}

/** What the dashboard shows: whether the check can run and the last few hints (wall-clock ms). */
export type FastDropView = Readonly<{ status: FastDropStatus; recent: ReadonlyArray<Readonly<{ trackId: number; at: number }>> }>;

export const FAST_DROP_IDLE: FastDropView = Object.freeze({ status: 'waiting', recent: Object.freeze([]) });

/** The next view, or the same object when nothing changed (so React skips the render). */
export function nextFastDropView(previous: FastDropView, status: FastDropStatus, hints: readonly FastDropHint[], now: number): FastDropView {
  if (status === previous.status && !hints.length) return previous;
  return { status, recent: [...previous.recent, ...hints.map((hint) => ({ trackId: hint.trackId, at: now }))].slice(-3) };
}

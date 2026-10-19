import type { CsiPacket } from './wifi-sensing-protocol.ts';

export type SensingState = 'UNCALIBRATED' | 'CALIBRATING' | 'READY' | 'NO PRESENCE'
  | 'PRESENCE' | 'MOTION' | 'HIGH MOTION' | 'SIGNAL LOST';
/**
 * Where the per-report motion sample comes from. `jitter` is the firmware's
 * gain-independent frame-to-frame decorrelation (firmware 0.3+); `amplitude`
 * is the browser's own log-amplitude change between reports, for older firmware.
 */
export type MotionSource = 'jitter' | 'amplitude';
/**
 * Empty-room reference, so thresholds scale with whatever noise this AP, board
 * and room have. `presenceNoise` is the 95th percentile of the presence
 * statistic during calibration; `motionNoise` is the median of the rolling
 * motion level, which a few seconds of movement during calibration barely shift.
 */
export type Baseline = {
  channel: number; csiLen: number; bins: number[]; motionSource: MotionSource;
  presenceNoise: number; motionNoise: number; createdAt: number;
  /** Firmware 0.5+: calibration median of the slow (~300 ms) jitter; null when the firmware sends none. */
  slowMotionNoise: number | null;
  /** Motion noise of the calibration itself. Raised thresholds are capped by it, and it is
   * stored with the baseline so a reload cannot make a raised baseline the new reference. */
  calibratedMotionNoise?: number;
  calibratedSlowMotionNoise?: number | null;
  /** Operator-declared empty reference. Quiet occupied windows must never replace its shape. */
  emptyReferenceAt?: number;
};
export type SensingReading = {
  state: SensingState; presence: boolean; confidence: number; motion: number;
  motionIntensity: number; suddenMotion: boolean; signalVariance: number;
  calibrationProgress: number; receivedAt: number;
  /** When motion (or a strong static change) was last seen; null before any. */
  lastMotionAt: number | null;
};

export const CALIBRATION_MS = 20_000;
export const MIN_CALIBRATION_FRAMES = 30;
export const SIGNAL_TIMEOUT_MS = 5_000;
const MAX_CALIBRATION_FRAMES = 300;
const BASELINE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** EMA weight per report. At 5 reports/s the time constant is about 0.8 s. */
const SMOOTHING = 0.25;
/** Reports in the rolling motion median, about 3 s at 5 reports/s. */
const MOTION_WINDOW = 15;
const MIN_MOTION_SAMPLES = 3;
/** Margins over the empty-room 95th percentile. */
const PRESENCE_MARGIN = 1.5;
// Jitter: replaying a labeled hand-wave recording through this engine, 1.5x the
// calibration median detected 16/16 waving phases whichever still phase was used
// to calibrate; a 95th-percentile rule detected 8/16 because brief movement in the
// calibration window inflated it. MOTION starts at 1.375x the threshold.
const MOTION_MARGIN: Record<MotionSource, number> = { jitter: 1.5, amplitude: 1.25 };
/**
 * Calibration medians measured 0.01-0.04 when the area was still and about 0.2
 * while the operator moved. Above this the UI asks for a quieter recalibration.
 */
export const BUSY_CALIBRATION_JITTER = 0.08;
/**
 * Slow (~300 ms) jitter margin over its calibration median. On a 45-minute office
 * recording, 17/19 walks to or from the desk crossed it at every margin from 1.5
 * to 3; higher margins only cut MOTION while seated (48% -> 42%) and away, so 3.
 */
const SLOW_MOTION_MARGIN = 3;
/**
 * Amplitude deviation from the baseline drifts with AGC and the room over
 * minutes; on the board it flagged presence through quiet stretches. With
 * jitter available, deviation counts only when it is this many times the threshold.
 *
 * It is also the only signal that tells a still person from an empty room. On
 * public ESP32 recordings (espectre: 5 chips, 4 rooms, scripts/score-wifi-csi-sessions.ts)
 * no jitter, drift or breathing feature separated them (AUC 0.43-0.63), while
 * deviation from the empty-room shape did: lowering this factor from 3 to 2 took
 * still-person recordings read as present from 0.80 to 0.91 (tuning split) without
 * raising false presence in empty rooms, and kept 19/19 office walks.
 */
const JITTER_MODE_DEVIATION_FACTOR = 2;
/**
 * How long presence holds after the last positive report. With jitter, presence
 * is occupancy: a seated person who moves at least every two minutes (typing,
 * reaching, shifting) stays present, like an office occupancy sensor. A truly
 * motionless person was not separable on the board: the best still-presence
 * feature (sub-1 Hz drift) reached AUC 0.76 seated vs away, breathing-band
 * power 0.63, static channel shape 0.62. Amplitude-only firmware keeps 2 s.
 */
export const PRESENCE_HOLD_MS: Record<MotionSource, number> = { jitter: 120_000, amplitude: 2_000 };
const MIN_PRESENCE_THRESHOLD = 0.02;
/** Floors per motion source: below these the room is quieter than the measurement can resolve. */
const MIN_MOTION_THRESHOLD: Record<MotionSource, number> = { jitter: 0.005, amplitude: 0.01 };

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};
const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))] : 0;
};
const vector = (packet: CsiPacket) => packet.amplitude.map(value => Math.log1p(value));
/** Median absolute per-bin difference: one outlier bin cannot dominate. */
const difference = (left: number[], right: number[]) => median(left.map((v, i) => Math.abs(v - right[i])));
const smooth = (previous: number[] | null, current: number[]) =>
  previous ? current.map((v, i) => previous[i] + SMOOTHING * (v - previous[i])) : current;
const rollingMedians = (values: number[]) =>
  values.map((_, i) => median(values.slice(Math.max(0, i - MOTION_WINDOW + 1), i + 1)));
const sourceOf = (packet: CsiPacket): MotionSource => packet.jitter === undefined ? 'amplitude' : 'jitter';
const hasSlow = (packet: CsiPacket) => packet.jitterSlow !== undefined;
/** 0 at the threshold, 1 at 2.5x the threshold. */
const motionScore = (level: number, threshold: number) => clamp((level / threshold - 1) / 1.5);

type CalibrationFrame = { vector: number[]; jitter: number | null; delta: number | null; slow: number | null };

/**
 * Everything the engine remembers, as plain JSON, so the server can run it on
 * each board post and carry it to the next one (serverless instances keep
 * nothing between requests). Floats are rounded to keep the stored row small.
 */
export type EngineState = Readonly<{
  v: 1;
  baseline: Baseline | null;
  calibrationStart: number;
  calibrationEmpty?: boolean;
  calibration: CalibrationFrame[];
  previous: number[] | null;
  smoothed: number[] | null;
  recentMotion: number[];
  recentSlow: number[];
  presentVotes: number;
  lastPositiveAt: number | null;
  present: boolean;
  lastAt: number;
  current: SensingReading | null;
  mismatchedReports: number;
  refineWindow: CalibrationFrame[];
  refineHistory: Baseline[];
  reportsSinceRefine: number;
  refinements: number;
}>;

const round = (value: number) => Math.round(value * 1e5) / 1e5;
const roundAll = (values: readonly number[]) => values.map(round);
const roundFrame = (frame: CalibrationFrame): CalibrationFrame => ({ vector: roundAll(frame.vector),
  jitter: frame.jitter === null ? null : round(frame.jitter), delta: frame.delta === null ? null : round(frame.delta),
  slow: frame.slow === null ? null : round(frame.slow) });
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const finiteOrNull = (value: unknown) => value === null || finite(value);
const numbers = (value: unknown, max: number): value is number[] =>
  Array.isArray(value) && value.length <= max && value.every(finite);
const isFrame = (value: unknown): value is CalibrationFrame => {
  const frame = value as CalibrationFrame | null;
  return Boolean(frame && typeof frame === 'object' && numbers(frame.vector, 64) && frame.vector.length >= 4
    && finiteOrNull(frame.jitter) && finiteOrNull(frame.delta) && finiteOrNull(frame.slow));
};
/**
 * Reports in a row that lack the baseline's motion fields before the baseline is
 * dropped as belonging to other firmware (~5 s). A single report can lack jitter
 * after a gap in AP frames; dropping the calibration for that wiped it on replay.
 */
const SOURCE_CHANGE_REPORTS = 25;
/**
 * Self-correcting calibration. A busy operator cannot wait for a still room, so
 * after the first calibration the engine evaluates the latest 20 s every 5 s and
 * keeps those candidates for 10 minutes. It adopts the candidate at the 25th
 * percentile of motion level when that is clearly quieter than the baseline. The
 * single quietest window was tried first: on the board it pulled thresholds to a
 * freak lull and then reported HIGH MOTION for minutes. A busier window is never
 * adopted here; only the slower raise below can lift the motion thresholds.
 */
const REFINE_WINDOW_REPORTS = 100;
const REFINE_EVERY_REPORTS = 25;
const REFINE_IMPROVEMENT = 0.8;
const REFINE_HISTORY = 120;
const REFINE_MIN_HISTORY = 12;
const REFINE_PERCENTILE = 0.25;
/**
 * Thresholds that can only fall go wrong when the room itself gets noisier: a
 * public C6 recording of an empty bedroom, taken on another day than its
 * calibration, had 2.5x the jitter floor and read MOTION for all ten minutes.
 * The motion thresholds are raised only when even the quietest tenth of the
 * last five or more minutes is 1.5x louder than the baseline on both lags, and
 * never above 4x the operator's calibration. A seated person who types still
 * leaves quieter windows than that (office replay: 19/19 walks kept). The
 * empty-room shape (`bins`, `presenceNoise`) is never raised, because a person
 * sitting still is exactly what it must keep detecting.
 */
const RAISE_MIN_HISTORY = 60;
const RAISE_PERCENTILE = 0.1;
const RAISE_FACTOR = 1.5;
const RAISE_CAP = 4;

/** Experimental CSI detector. Calibration never implies human identity. */
export class WifiSensingEngine {
  private baseline: Baseline | null = null;
  private calibrationStart = 0;
  private calibrationEmpty = false;
  private calibration: CalibrationFrame[] = [];
  private previous: number[] | null = null;
  private smoothed: number[] | null = null;
  private recentMotion: number[] = [];
  private recentSlow: number[] = [];
  private presentVotes = 0;
  private lastPositiveAt: number | null = null;
  private present = false;
  private lastAt = 0;
  private current: SensingReading | null = null;
  private mismatchedReports = 0;
  private refineWindow: CalibrationFrame[] = [];
  private refineHistory: Baseline[] = [];
  private reportsSinceRefine = 0;
  private refinements = 0;

  getBaseline() { return this.baseline; }

  exportState(): EngineState {
    const baseline = (value: Baseline): Baseline => ({ ...value, bins: roundAll(value.bins),
      presenceNoise: round(value.presenceNoise), motionNoise: round(value.motionNoise) });
    return { v: 1, baseline: this.baseline && baseline(this.baseline), calibrationStart: this.calibrationStart,
      calibrationEmpty: this.calibrationEmpty,
      calibration: this.calibration.map(roundFrame), previous: this.previous && roundAll(this.previous),
      smoothed: this.smoothed && roundAll(this.smoothed), recentMotion: roundAll(this.recentMotion),
      recentSlow: roundAll(this.recentSlow), presentVotes: this.presentVotes, lastPositiveAt: this.lastPositiveAt,
      present: this.present, lastAt: this.lastAt, current: this.current, mismatchedReports: this.mismatchedReports,
      refineWindow: this.refineWindow.map(roundFrame), refineHistory: this.refineHistory.map(baseline),
      reportsSinceRefine: this.reportsSinceRefine, refinements: this.refinements };
  }

  /** Restores exportState() output. Anything malformed is refused whole and the engine starts fresh. */
  static fromState(value: unknown, now = Date.now()): WifiSensingEngine {
    const engine = new WifiSensingEngine();
    const state = value as EngineState | null;
    if (!state || typeof state !== 'object' || state.v !== 1) return engine;
    const probe = new WifiSensingEngine();
    const validBaseline = (b: unknown) => probe.restoreBaseline(b as Baseline, now);
    const ok = (state.baseline === null || validBaseline(state.baseline))
      && finite(state.calibrationStart) && (state.calibrationEmpty === undefined || typeof state.calibrationEmpty === 'boolean')
      && Array.isArray(state.calibration) && state.calibration.length <= MAX_CALIBRATION_FRAMES
      && state.calibration.every(isFrame)
      && (state.previous === null || numbers(state.previous, 64)) && (state.smoothed === null || numbers(state.smoothed, 64))
      && numbers(state.recentMotion, MOTION_WINDOW) && numbers(state.recentSlow, MOTION_WINDOW)
      && Number.isInteger(state.presentVotes) && finiteOrNull(state.lastPositiveAt) && typeof state.present === 'boolean'
      && finite(state.lastAt) && Number.isInteger(state.mismatchedReports)
      && Array.isArray(state.refineWindow) && state.refineWindow.length <= REFINE_WINDOW_REPORTS && state.refineWindow.every(isFrame)
      && Array.isArray(state.refineHistory) && state.refineHistory.length <= REFINE_HISTORY
      // History entries are compared, never adopted as-is past their age, so only their shape matters.
      && state.refineHistory.every(b => probe.restoreBaseline({ ...b, createdAt: now }, now))
      && Number.isInteger(state.reportsSinceRefine) && Number.isInteger(state.refinements);
    if (!ok) return engine;
    Object.assign(engine, {
      baseline: state.baseline, calibrationStart: state.calibrationStart, calibration: [...state.calibration],
      calibrationEmpty: state.calibrationEmpty ?? false,
      previous: state.previous, smoothed: state.smoothed, recentMotion: [...state.recentMotion],
      recentSlow: [...state.recentSlow], presentVotes: state.presentVotes, lastPositiveAt: state.lastPositiveAt,
      present: state.present, lastAt: state.lastAt, current: state.current && typeof state.current === 'object' ? state.current : null,
      mismatchedReports: state.mismatchedReports, refineWindow: [...state.refineWindow],
      refineHistory: [...state.refineHistory], reportsSinceRefine: state.reportsSinceRefine, refinements: state.refinements,
    });
    return engine;
  }

  restoreBaseline(value: Baseline | null, now = Date.now()) {
    if (!value || !Array.isArray(value.bins) || value.bins.length < 4 || value.bins.length > 64
      || !value.bins.every(Number.isFinite)
      || (value.motionSource !== 'jitter' && value.motionSource !== 'amplitude')
      || !Number.isFinite(value.presenceNoise) || value.presenceNoise < 0
      || !Number.isFinite(value.motionNoise) || value.motionNoise < 0
      || !(value.slowMotionNoise === null || (Number.isFinite(value.slowMotionNoise) && value.slowMotionNoise >= 0))
      || !Number.isInteger(value.channel) || !Number.isInteger(value.csiLen)
      || !Number.isFinite(value.createdAt) || now - value.createdAt > BASELINE_MAX_AGE_MS
      || (value.emptyReferenceAt !== undefined && (!Number.isFinite(value.emptyReferenceAt)
        || value.emptyReferenceAt > now || now - value.emptyReferenceAt > BASELINE_MAX_AGE_MS))) return false;
    const finiteOrNull = (n: unknown) => n === undefined || n === null || (Number.isFinite(n) && (n as number) >= 0);
    if (!finiteOrNull(value.calibratedMotionNoise) || !finiteOrNull(value.calibratedSlowMotionNoise)) return false;
    this.baseline = value;
    return true;
  }
  startCalibration(now = Date.now(), emptyRoom = false) {
    this.calibrationStart = now;
    this.calibrationEmpty = emptyRoom;
    this.calibration = [];
    this.baseline = null;
    this.previous = null;
    this.smoothed = null;
    this.recentMotion = [];
    this.recentSlow = [];
    this.present = false;
    this.presentVotes = 0;
    this.lastPositiveAt = null;
    this.current = null;
    this.refineWindow = [];
    this.refineHistory = [];
    this.reportsSinceRefine = 0;
    this.refinements = 0;
  }
  resetSignal() {
    this.previous = null;
    this.smoothed = null;
    this.recentMotion = [];
    this.recentSlow = [];
    this.lastAt = 0;
    this.current = null;
  }
  /**
   * The reports stopped for a while (a board posting part of each period, or a
   * reboot). Rolling windows and presence votes must not join samples from both
   * sides of the hole; presence itself and its hold, the baseline and the
   * refinement history are kept, and so is the slow amplitude average, which
   * describes the room rather than the last second.
   */
  breakContinuity() {
    this.previous = null;
    this.recentMotion = [];
    this.recentSlow = [];
    this.presentVotes = 0;
  }
  getReading(now = Date.now()): SensingReading | null {
    if (!this.current) return null;
    if (now - this.lastAt > SIGNAL_TIMEOUT_MS) {
      return { ...this.current, state: 'SIGNAL LOST', presence: false, confidence: 0, motion: 0, suddenMotion: false };
    }
    return this.current;
  }

  isCalibrating() { return this.calibrationStart !== 0; }
  /** How many times a quieter 20 s replaced the baseline since it was set. */
  autoRefinements() { return this.refinements; }

  /** True when the stored baseline was probably calibrated while something moved. */
  calibrationLooksBusy() {
    return Boolean(this.baseline && this.baseline.motionSource === 'jitter'
      && this.baseline.motionNoise > BUSY_CALIBRATION_JITTER);
  }

  /** Thresholds the live statistics are compared with. */
  thresholds() {
    if (!this.baseline) return null;
    return {
      presence: Math.max(MIN_PRESENCE_THRESHOLD, this.baseline.presenceNoise * PRESENCE_MARGIN),
      motion: Math.max(MIN_MOTION_THRESHOLD[this.baseline.motionSource],
        this.baseline.motionNoise * MOTION_MARGIN[this.baseline.motionSource]),
      slowMotion: this.baseline.slowMotionNoise === null ? null
        : Math.max(MIN_MOTION_THRESHOLD.jitter, this.baseline.slowMotionNoise * SLOW_MOTION_MARGIN),
    };
  }

  private finishCalibration(packet: CsiPacket, now: number) {
    const measured = this.computeBaseline(this.calibration, packet, now);
    this.baseline = { ...measured,
      ...(this.calibrationEmpty ? { emptyReferenceAt: now } : {}),
      calibratedMotionNoise: measured.motionNoise, calibratedSlowMotionNoise: measured.slowMotionNoise };
    this.calibrationStart = 0;
    this.calibrationEmpty = false;
    this.calibration = [];
    this.refineWindow = [];
    this.refineHistory = [];
    this.reportsSinceRefine = 0;
    this.refinements = 0;
  }

  /** Adopt the latest 20 s as the baseline when it is clearly quieter; raise motion
   * thresholds when the room's own floor has risen for minutes. */
  private refine(packet: CsiPacket, now: number) {
    if (!this.baseline || this.refineWindow.length < REFINE_WINDOW_REPORTS
      || ++this.reportsSinceRefine < REFINE_EVERY_REPORTS) return;
    this.reportsSinceRefine = 0;
    const latest = this.computeBaseline(this.refineWindow, packet, now);
    const current = this.baseline;
    if (latest.motionSource !== current.motionSource
      || (latest.slowMotionNoise === null) !== (current.slowMotionNoise === null)) return;
    this.refineHistory.push(latest);
    if (this.refineHistory.length > REFINE_HISTORY) this.refineHistory.shift();
    if (this.refineHistory.length < REFINE_MIN_HISTORY) return;
    // Rank windows by their louder channel relative to the current baseline.
    const loudness = (b: Baseline) => Math.max(b.motionNoise / current.motionNoise,
      b.slowMotionNoise !== null && current.slowMotionNoise ? b.slowMotionNoise / current.slowMotionNoise : 0);
    const ranked = [...this.refineHistory].sort((a, b) => loudness(a) - loudness(b));
    // A refinement window is measured, not calibrated: it carries the calibration's
    // reference forward, or the next raise would be capped at 4x the lowered noise.
    const candidate = { ...ranked[Math.floor(REFINE_PERCENTILE * (ranked.length - 1))], createdAt: now,
      calibratedMotionNoise: current.calibratedMotionNoise ?? current.motionNoise,
      calibratedSlowMotionNoise: current.calibratedSlowMotionNoise ?? current.slowMotionNoise };
    const fastQuieter = candidate.motionNoise < current.motionNoise * REFINE_IMPROVEMENT;
    const slowQuieter = candidate.slowMotionNoise !== null && current.slowMotionNoise !== null
      && candidate.slowMotionNoise < current.slowMotionNoise * REFINE_IMPROVEMENT;
    const fastNotWorse = candidate.motionNoise <= current.motionNoise;
    const slowNotWorse = candidate.slowMotionNoise === null || current.slowMotionNoise === null
      || candidate.slowMotionNoise <= current.slowMotionNoise;
    if ((fastQuieter || slowQuieter) && fastNotWorse && slowNotWorse) {
      this.baseline = current.emptyReferenceAt === undefined ? candidate : { ...candidate,
        bins: current.bins, presenceNoise: current.presenceNoise, emptyReferenceAt: current.emptyReferenceAt };
      this.refinements++;
      return;
    }
    if (this.refineHistory.length < RAISE_MIN_HISTORY) return;
    const floor = ranked[Math.floor(RAISE_PERCENTILE * (ranked.length - 1))];
    const fastRose = floor.motionNoise > current.motionNoise * RAISE_FACTOR;
    const slowRose = current.slowMotionNoise === null || floor.slowMotionNoise === null
      || floor.slowMotionNoise > current.slowMotionNoise * RAISE_FACTOR;
    if (!fastRose || !slowRose) return;
    const capFast = current.calibratedMotionNoise ?? current.motionNoise;
    const capSlow = current.calibratedSlowMotionNoise ?? current.slowMotionNoise;
    const motionNoise = Math.min(floor.motionNoise, capFast * RAISE_CAP);
    const slowMotionNoise = current.slowMotionNoise === null || floor.slowMotionNoise === null
      ? current.slowMotionNoise
      : Math.min(floor.slowMotionNoise, (capSlow ?? current.slowMotionNoise) * RAISE_CAP);
    if (motionNoise <= current.motionNoise) return;
    this.baseline = { ...current, motionNoise, slowMotionNoise, createdAt: now,
      calibratedMotionNoise: capFast, calibratedSlowMotionNoise: capSlow };
    this.refinements++;
  }

  private computeBaseline(frames: CalibrationFrame[], packet: CsiPacket, now: number): Baseline {
    // Replay the frames through the same smoothing and motion statistics used
    // live, so the baseline describes exactly what is compared later.
    const smoothedFrames: number[][] = [];
    for (const frame of frames) smoothedFrames.push(smooth(smoothedFrames.at(-1) ?? null, frame.vector));
    const settled = smoothedFrames.slice(Math.min(5, smoothedFrames.length - 1));
    const bins = settled[0].map((_, i) => median(settled.map(frame => frame[i])));
    const presenceStats = settled.map(frame => difference(frame, bins));
    // The source is what most calibration reports carried, not whatever the last one had.
    const withJitter = frames.filter(frame => frame.jitter !== null).length;
    const motionSource: MotionSource = withJitter * 2 >= frames.length ? 'jitter' : 'amplitude';
    const motionSamples = frames.flatMap(frame => {
      const value = motionSource === 'jitter' ? frame.jitter : frame.delta;
      return value === null ? [] : [value];
    });
    const rolling = rollingMedians(motionSamples).slice(Math.min(MOTION_WINDOW - 1, Math.max(0, motionSamples.length - 1)));
    const slowSamples = frames.flatMap(frame => frame.slow === null ? [] : [frame.slow]);
    const slowPresent = slowSamples.length * 2 >= frames.length;
    const slowRolling = rollingMedians(slowSamples).slice(Math.min(MOTION_WINDOW - 1, Math.max(0, slowSamples.length - 1)));
    return {
      bins, channel: packet.channel, csiLen: packet.csiLen, createdAt: now, motionSource,
      presenceNoise: quantile(presenceStats, 0.95),
      motionNoise: median(rolling),
      slowMotionNoise: slowPresent && slowRolling.length ? median(slowRolling) : null,
    };
  }

  ingest(packet: CsiPacket, now = Date.now()): SensingReading {
    const current = vector(packet);
    const formatMismatch = Boolean(this.baseline && (this.baseline.motionSource !== sourceOf(packet)
      || (this.baseline.slowMotionNoise !== null) !== hasSlow(packet)));
    this.mismatchedReports = formatMismatch ? this.mismatchedReports + 1 : 0;
    if (this.baseline && (this.baseline.channel !== packet.channel || this.baseline.csiLen !== packet.csiLen
      || this.baseline.bins.length !== current.length || this.mismatchedReports >= SOURCE_CHANGE_REPORTS)) {
      this.baseline = null;
      this.present = false;
      this.presentVotes = 0;
      this.lastPositiveAt = null;
      this.mismatchedReports = 0;
    }
    const source = this.baseline?.motionSource ?? sourceOf(packet);
    if (this.previous && this.previous.length !== current.length) this.resetSignal();
    const previous = this.previous;
    const delta = previous ? difference(current, previous) : 0;
    // One motion sample per report: the firmware's jitter, or the amplitude change from the previous report.
    const sample = source === 'jitter' ? packet.jitter ?? null : previous ? delta : null;
    this.previous = current;
    this.smoothed = smooth(this.smoothed, current);
    this.lastAt = now;
    if (sample !== null) {
      this.recentMotion.push(sample);
      if (this.recentMotion.length > MOTION_WINDOW) this.recentMotion.shift();
    }
    const slowSample = packet.jitterSlow ?? null;
    if (slowSample !== null) {
      this.recentSlow.push(slowSample);
      if (this.recentSlow.length > MOTION_WINDOW) this.recentSlow.shift();
    }
    const motionLevel = median(this.recentMotion);

    if (this.calibrationStart) {
      if (this.calibration.length < MAX_CALIBRATION_FRAMES) {
        this.calibration.push({ vector: current, jitter: packet.jitter ?? null, delta: previous ? delta : null, slow: slowSample });
      }
      const progress = clamp((now - this.calibrationStart) / CALIBRATION_MS);
      if (progress >= 1 && this.calibration.length >= MIN_CALIBRATION_FRAMES) {
        this.finishCalibration(packet, now);
      } else {
        return this.current = { state: 'CALIBRATING', presence: false, confidence: 0, motion: 0,
          motionIntensity: motionLevel, suddenMotion: false, signalVariance: delta,
          calibrationProgress: progress, receivedAt: now, lastMotionAt: null };
      }
    }
    const limits = this.thresholds();
    if (!limits || !this.baseline) {
      return this.current = { state: 'UNCALIBRATED', presence: false, confidence: 0, motion: 0,
        motionIntensity: motionLevel, suddenMotion: false, signalVariance: delta,
        calibrationProgress: 0, receivedAt: now, lastMotionAt: null };
    }
    this.refineWindow.push({ vector: current, jitter: packet.jitter ?? null, delta: previous ? delta : null, slow: slowSample });
    if (this.refineWindow.length > REFINE_WINDOW_REPORTS) this.refineWindow.shift();
    this.refine(packet, now);
    const deviation = difference(this.smoothed, this.baseline.bins);
    // Hand-scale motion shows in the fast jitter, walking in the slow one; either counts.
    // A median of fewer than three samples is one spike; that happens only right
    // after a start or a gap in the reports, where it must not read as motion.
    const motion = Math.max(this.recentMotion.length < MIN_MOTION_SAMPLES ? 0 : motionScore(motionLevel, limits.motion),
      limits.slowMotion === null || this.recentSlow.length < MIN_MOTION_SAMPLES ? 0
        : motionScore(median(this.recentSlow), limits.slowMotion));
    const deviationLimit = source === 'jitter' ? limits.presence * JITTER_MODE_DEVIATION_FACTOR : limits.presence;
    const candidate = deviation > deviationLimit || motion >= 0.25;
    this.presentVotes = candidate ? Math.min(10, this.presentVotes + 1) : 0;
    if (this.presentVotes >= 5) this.present = true;
    if (candidate && this.present) this.lastPositiveAt = now;
    if (this.present && this.lastPositiveAt !== null && now - this.lastPositiveAt > PRESENCE_HOLD_MS[source]) {
      this.present = false;
    }
    const confidence = Math.max(clamp((deviation - deviationLimit) / (deviationLimit * 2)), motion);
    const suddenMotion = (sample ?? 0) > limits.motion * 4;
    const state: SensingState = !this.present ? 'NO PRESENCE'
      : motion >= 0.75 ? 'HIGH MOTION' : motion >= 0.25 ? 'MOTION' : 'PRESENCE';
    return this.current = { state, presence: this.present, confidence, motion,
      motionIntensity: motionLevel, suddenMotion, signalVariance: deviation,
      calibrationProgress: 1, receivedAt: now, lastMotionAt: this.lastPositiveAt };
  }
}

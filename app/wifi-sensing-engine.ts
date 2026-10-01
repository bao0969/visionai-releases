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
};
export type SensingReading = {
  state: SensingState; presence: boolean; confidence: number; motion: number;
  motionIntensity: number; suddenMotion: boolean; signalVariance: number;
  calibrationProgress: number; receivedAt: number;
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
 * Amplitude deviation from the baseline drifts with AGC and the room over
 * minutes; on the board it flagged presence through quiet stretches. With
 * jitter available, deviation counts only when it is this many times the threshold.
 */
const JITTER_MODE_DEVIATION_FACTOR = 3;
/** Reports without a positive before presence clears: 10 s for jitter (presence = recent motion), 2 s otherwise. */
const LEAVE_REPORTS: Record<MotionSource, number> = { jitter: 50, amplitude: 10 };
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

type CalibrationFrame = { vector: number[]; motion: number | null };

/** Experimental CSI detector. Calibration never implies human identity. */
export class WifiSensingEngine {
  private baseline: Baseline | null = null;
  private calibrationStart = 0;
  private calibration: CalibrationFrame[] = [];
  private previous: number[] | null = null;
  private smoothed: number[] | null = null;
  private recentMotion: number[] = [];
  private presentVotes = 0;
  private absentVotes = 0;
  private present = false;
  private lastAt = 0;
  private current: SensingReading | null = null;

  getBaseline() { return this.baseline; }
  restoreBaseline(value: Baseline | null, now = Date.now()) {
    if (!value || !Array.isArray(value.bins) || value.bins.length < 4 || value.bins.length > 64
      || !value.bins.every(Number.isFinite)
      || (value.motionSource !== 'jitter' && value.motionSource !== 'amplitude')
      || !Number.isFinite(value.presenceNoise) || value.presenceNoise < 0
      || !Number.isFinite(value.motionNoise) || value.motionNoise < 0
      || !Number.isInteger(value.channel) || !Number.isInteger(value.csiLen)
      || !Number.isFinite(value.createdAt) || now - value.createdAt > BASELINE_MAX_AGE_MS) return false;
    this.baseline = value;
    return true;
  }
  startCalibration(now = Date.now()) {
    this.calibrationStart = now;
    this.calibration = [];
    this.baseline = null;
    this.previous = null;
    this.smoothed = null;
    this.recentMotion = [];
    this.present = false;
    this.presentVotes = this.absentVotes = 0;
    this.current = null;
  }
  resetSignal() {
    this.previous = null;
    this.smoothed = null;
    this.recentMotion = [];
    this.lastAt = 0;
    this.current = null;
  }
  getReading(now = Date.now()): SensingReading | null {
    if (!this.current) return null;
    if (now - this.lastAt > SIGNAL_TIMEOUT_MS) {
      return { ...this.current, state: 'SIGNAL LOST', presence: false, confidence: 0, motion: 0, suddenMotion: false };
    }
    return this.current;
  }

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
    };
  }

  private finishCalibration(packet: CsiPacket, now: number) {
    // Replay the calibration frames through the same smoothing and motion
    // statistics used live, so the percentiles describe exactly what is compared later.
    const smoothedFrames: number[][] = [];
    for (const frame of this.calibration) smoothedFrames.push(smooth(smoothedFrames.at(-1) ?? null, frame.vector));
    const settled = smoothedFrames.slice(Math.min(5, smoothedFrames.length - 1));
    const bins = settled[0].map((_, i) => median(settled.map(frame => frame[i])));
    const presenceStats = settled.map(frame => difference(frame, bins));
    const motionSamples = this.calibration.flatMap(frame => frame.motion === null ? [] : [frame.motion]);
    const rolling = rollingMedians(motionSamples).slice(Math.min(MOTION_WINDOW - 1, Math.max(0, motionSamples.length - 1)));
    this.baseline = {
      bins, channel: packet.channel, csiLen: packet.csiLen, createdAt: now, motionSource: sourceOf(packet),
      presenceNoise: quantile(presenceStats, 0.95),
      motionNoise: median(rolling),
    };
    this.calibrationStart = 0;
    this.calibration = [];
  }

  ingest(packet: CsiPacket, now = Date.now()): SensingReading {
    const current = vector(packet);
    const source = sourceOf(packet);
    if (this.baseline && (this.baseline.channel !== packet.channel || this.baseline.csiLen !== packet.csiLen
      || this.baseline.bins.length !== current.length || this.baseline.motionSource !== source)) {
      this.baseline = null;
      this.present = false;
      this.presentVotes = this.absentVotes = 0;
    }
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
    const motionLevel = median(this.recentMotion);

    if (this.calibrationStart) {
      if (this.calibration.length < MAX_CALIBRATION_FRAMES) this.calibration.push({ vector: current, motion: sample });
      const progress = clamp((now - this.calibrationStart) / CALIBRATION_MS);
      if (progress >= 1 && this.calibration.length >= MIN_CALIBRATION_FRAMES) {
        this.finishCalibration(packet, now);
      } else {
        return this.current = { state: 'CALIBRATING', presence: false, confidence: 0, motion: 0,
          motionIntensity: motionLevel, suddenMotion: false, signalVariance: delta,
          calibrationProgress: progress, receivedAt: now };
      }
    }
    const limits = this.thresholds();
    if (!limits || !this.baseline) {
      return this.current = { state: 'UNCALIBRATED', presence: false, confidence: 0, motion: 0,
        motionIntensity: motionLevel, suddenMotion: false, signalVariance: delta,
        calibrationProgress: 0, receivedAt: now };
    }
    const deviation = difference(this.smoothed, this.baseline.bins);
    // 0 at the motion threshold, 1 at 2.5x the threshold.
    const motion = clamp((motionLevel / limits.motion - 1) / 1.5);
    const deviationLimit = source === 'jitter' ? limits.presence * JITTER_MODE_DEVIATION_FACTOR : limits.presence;
    const candidate = deviation > deviationLimit || motion >= 0.25;
    this.presentVotes = candidate ? Math.min(10, this.presentVotes + 1) : 0;
    this.absentVotes = candidate ? 0 : Math.min(LEAVE_REPORTS[source], this.absentVotes + 1);
    if (this.presentVotes >= 5) this.present = true;
    if (this.absentVotes >= LEAVE_REPORTS[source]) this.present = false;
    const confidence = Math.max(clamp((deviation - deviationLimit) / (deviationLimit * 2)), motion);
    const suddenMotion = (sample ?? 0) > limits.motion * 4;
    const state: SensingState = !this.present ? 'NO PRESENCE'
      : motion >= 0.75 ? 'HIGH MOTION' : motion >= 0.25 ? 'MOTION' : 'PRESENCE';
    return this.current = { state, presence: this.present, confidence, motion,
      motionIntensity: motionLevel, suddenMotion, signalVariance: deviation,
      calibrationProgress: 1, receivedAt: now };
  }
}

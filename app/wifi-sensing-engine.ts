import type { CsiPacket } from './wifi-sensing-protocol.ts';

export type SensingState = 'UNCALIBRATED' | 'CALIBRATING' | 'READY' | 'NO PRESENCE'
  | 'PRESENCE' | 'MOTION' | 'HIGH MOTION' | 'SIGNAL LOST';
/**
 * Empty-room reference. `presenceNoise` and `motionNoise` are the 95th
 * percentiles of the presence and motion statistics measured on the empty room
 * itself, so thresholds scale with whatever noise this AP, board and room have.
 */
export type Baseline = {
  channel: number; csiLen: number; bins: number[];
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
/** Margins over the empty-room 95th percentile. Measured HE CSI on ESP32-C6 is noisy. */
const PRESENCE_MARGIN = 1.5;
const MOTION_MARGIN = 1.25;
const MIN_PRESENCE_THRESHOLD = 0.02;
const MIN_MOTION_THRESHOLD = 0.01;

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

/** Experimental amplitude-only detector. Calibration never implies human identity. */
export class WifiSensingEngine {
  private baseline: Baseline | null = null;
  private calibrationStart = 0;
  private calibration: number[][] = [];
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

  /** Thresholds the live statistics are compared with. */
  thresholds() {
    if (!this.baseline) return null;
    return {
      presence: Math.max(MIN_PRESENCE_THRESHOLD, this.baseline.presenceNoise * PRESENCE_MARGIN),
      motion: Math.max(MIN_MOTION_THRESHOLD, this.baseline.motionNoise * MOTION_MARGIN),
    };
  }

  private finishCalibration(packet: CsiPacket, now: number) {
    // Replay the calibration frames through the same smoothing and motion
    // statistics used live, so the percentiles describe exactly what is compared later.
    const smoothedFrames: number[][] = [];
    for (const frame of this.calibration) smoothedFrames.push(smooth(smoothedFrames.at(-1) ?? null, frame));
    const settled = smoothedFrames.slice(Math.min(5, smoothedFrames.length - 1));
    const bins = settled[0].map((_, i) => median(settled.map(frame => frame[i])));
    const presenceStats = settled.map(frame => difference(frame, bins));
    const deltas = this.calibration.slice(1).map((frame, i) => difference(frame, this.calibration[i]));
    this.baseline = {
      bins, channel: packet.channel, csiLen: packet.csiLen, createdAt: now,
      presenceNoise: quantile(presenceStats, 0.95),
      motionNoise: quantile(rollingMedians(deltas).slice(Math.min(MOTION_WINDOW - 1, deltas.length - 1)), 0.95),
    };
    this.calibrationStart = 0;
    this.calibration = [];
  }

  ingest(packet: CsiPacket, now = Date.now()): SensingReading {
    const current = vector(packet);
    if (this.baseline && (this.baseline.channel !== packet.channel || this.baseline.csiLen !== packet.csiLen
      || this.baseline.bins.length !== current.length)) {
      this.baseline = null;
      this.present = false;
      this.presentVotes = this.absentVotes = 0;
    }
    if (this.previous && this.previous.length !== current.length) this.resetSignal();
    const previous = this.previous;
    const delta = previous ? difference(current, previous) : 0;
    this.previous = current;
    this.smoothed = smooth(this.smoothed, current);
    this.lastAt = now;
    if (previous) {
      this.recentMotion.push(delta);
      if (this.recentMotion.length > MOTION_WINDOW) this.recentMotion.shift();
    }
    const motionLevel = median(this.recentMotion);

    if (this.calibrationStart) {
      if (this.calibration.length < MAX_CALIBRATION_FRAMES) this.calibration.push(current);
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
    const candidate = deviation > limits.presence || motion >= 0.25;
    this.presentVotes = candidate ? Math.min(10, this.presentVotes + 1) : 0;
    this.absentVotes = candidate ? 0 : Math.min(15, this.absentVotes + 1);
    if (this.presentVotes >= 5) this.present = true;
    if (this.absentVotes >= 10) this.present = false;
    const confidence = Math.max(clamp((deviation - limits.presence) / (limits.presence * 2)), motion);
    const suddenMotion = delta > limits.motion * 4;
    const state: SensingState = !this.present ? 'NO PRESENCE'
      : motion >= 0.75 ? 'HIGH MOTION' : motion >= 0.25 ? 'MOTION' : 'PRESENCE';
    return this.current = { state, presence: this.present, confidence, motion,
      motionIntensity: motionLevel, suddenMotion, signalVariance: deviation,
      calibrationProgress: 1, receivedAt: now };
  }
}

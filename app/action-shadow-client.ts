'use client';

/**
 * Loads the action shadow model (hash-pinned, same origin) and hands the pose
 * client somewhere to put each run's skeletons. Until the model is verified,
 * or if it never is, observations are dropped and the line says why. Nothing
 * here reaches alerts, storage or the network beyond the one model fetch.
 */

import { ActionShadow, describeActionShadow, type ActionFallConfirmation, type ActionObservation, type ActionShadowSummary, type ActionTrialScore } from '../lib/ai/action-shadow.ts';
import { parseActionModel } from '../lib/ai/action-model.ts';
import { ACTION_FALL_V2_MODEL, ACTION_SHADOW_MODEL } from './pose-assets.ts';
import { fetchModelBytes } from './vision-base.ts';

/** Pose about three times a second, the cadence the shadow model was trained
 * for (one sample every 0.33-0.6 s). Off the flag, pose stays at once a second. */
export const ACTION_SHADOW_POSE_INTERVAL_MS = 333;

export interface ActionShadowSink {
  observe(captureTimeMs: number, observations: readonly ActionObservation[]): void;
  resetTracks(): void;
}

export type ActionTrialSnapshot = Readonly<{
  status: 'loading' | 'ready' | 'failed' | 'stopped';
  error: string | null;
  scores: readonly ActionTrialScore[];
  fallPreview: boolean;
  /** 'v2': the fall-only v2 candidate is loaded; display only, alerts stay locked. */
  fallModel: ActionFallModel;
  fallConfirmations: readonly ActionFallConfirmation[];
  summary: ActionShadowSummary | null;
}>;

export type ActionFallModel = 'v1' | 'v2';

export class ActionShadowClient implements ActionShadowSink {
  private shadow: ActionShadow | null = null;
  private status: 'loading' | 'ready' | 'failed' = 'loading';
  private error: string | null = null;
  private stopped = false;
  private readonly fallPreview: boolean;
  private readonly fallModel: ActionFallModel;

  constructor(fallPreview = false, fallModel: ActionFallModel = 'v1') {
    this.fallPreview = fallPreview;
    this.fallModel = fallModel;
  }

  start(): void {
    const asset = this.fallModel === 'v2' ? ACTION_FALL_V2_MODEL : ACTION_SHADOW_MODEL;
    void fetchModelBytes(asset.url, asset.sha256)
      .then(({ bytes }) => {
        if (this.stopped) return;
        this.shadow = new ActionShadow(parseActionModel(JSON.parse(new TextDecoder().decode(bytes))), Date.now, { fallPreview: this.fallPreview });
        this.status = 'ready';
      })
      .catch((reason: unknown) => {
        this.status = 'failed';
        this.error = reason instanceof Error ? reason.message : String(reason);
      });
  }

  observe(captureTimeMs: number, observations: readonly ActionObservation[]): void {
    this.shadow?.observe(captureTimeMs, observations);
  }

  resetTracks(): void {
    this.shadow?.resetTracks();
  }

  describe(): string {
    if (this.status === 'failed') return `Không chạy: ${this.error ?? 'lỗi tải model'}`;
    if (!this.shadow) return 'Đang tải model…';
    return describeActionShadow(this.shadow.summary());
  }

  snapshot(nowMs: number): ActionTrialSnapshot {
    return {
      status: this.stopped ? 'stopped' : this.status,
      error: this.error,
      fallPreview: this.fallPreview,
      fallModel: this.fallModel,
      scores: this.stopped ? [] : this.shadow?.latest(nowMs) ?? [],
      fallConfirmations: this.stopped ? [] : this.shadow?.latestFalls(nowMs) ?? [],
      summary: this.shadow?.summary() ?? null,
    };
  }

  stop(): void {
    this.stopped = true;
    this.shadow = null;
  }
}

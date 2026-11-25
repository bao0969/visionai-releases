/**
 * Owner-enabled alerts for the fall trial (lib/ai/action-shadow.ts).
 *
 * The trial is not a BehaviorKind and the decision engine still cannot see it.
 * When the operator ticks "Gửi cảnh báo khi nghi té ngã", each new trial fall
 * event becomes one alert through the same delivery path as the others
 * (history, Telegram, Messenger), labelled as a trial that must be checked:
 * on the replay it catches 13/23 test falls with 2/81 false clips, and lying
 * down on a bed is its main confusion (reports/fall-transition-20261125.md).
 */

import type { ActionShadowEvent, ActionShadowSummary } from '../lib/ai/action-shadow.ts';

export type FallAlertCursor = Readonly<{ count: number }>;

export const FALL_ALERT_CONFIG_VERSION = 'fall-trial-alert-20261125';
export const FALL_ALERT_STORAGE_KEY = 'visionai.fallTrialAlerts';

/** Fall events the summary has counted since the cursor, newest last. */
export function newFallEvents(summary: ActionShadowSummary | null, cursor: FallAlertCursor): { events: ActionShadowEvent[]; cursor: FallAlertCursor } {
  if (!summary) return { events: [], cursor };
  const count = summary.events.falling ?? 0;
  if (count <= cursor.count) return { events: [], cursor: { count: Math.max(count, 0) } };
  const falls = summary.recent.filter((event) => event.kind === 'falling');
  return { events: falls.slice(-(count - cursor.count)), cursor: { count } };
}

export type DeliverableEvent = Readonly<{
  behavior: string;
  trackId: number | null;
  level: 'warning' | 'danger';
  label: string;
  confidence: number | null;
  confidenceBasis: string;
  reason: string;
  frameId: number;
  mediaTime: number;
  captureTime: number;
  modelVersion: string;
  configVersion: string;
}>;

export function fallTrialAlert(event: ActionShadowEvent, frame: Readonly<{ frameId: number; mediaTime: number; captureTime: number }>,
  modelSha256: string): DeliverableEvent {
  return {
    behavior: 'fall_trial',
    trackId: event.trackIds[0] ?? null,
    level: 'danger',
    label: `Nghi té ngã (thử nghiệm, cần kiểm tra) · người #${event.trackIds.join(', #')}`,
    confidence: event.peak,
    confidenceBasis: 'action_trial_score',
    reason: 'Khung xương đổi tư thế nhanh (xoay thân hoặc hạ hông) và mô hình té ngã vượt ngưỡng qua nhiều lần chấm; bản thử nghiệm có thể nhầm khi nằm xuống giường.',
    frameId: frame.frameId,
    mediaTime: frame.mediaTime,
    captureTime: frame.captureTime,
    modelVersion: `action-shadow:${modelSha256.slice(0, 12)}`,
    configVersion: FALL_ALERT_CONFIG_VERSION,
  };
}

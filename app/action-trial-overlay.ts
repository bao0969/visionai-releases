import type { Detection } from './vision-base.ts';
import type { ActionTrialSnapshot } from './action-shadow-client.ts';
import { ACTION_SCORE_MAX_AGE_MS } from '../lib/ai/action-shadow.ts';

const LABELS = { falling: 'té ngã', running: 'chạy', fighting: 'đánh nhau' } as const;

/** Display copy only. Do not use trial labels for frame evidence or alerts. */
export function actionTrialOverlay(detections: readonly Detection[], snapshot: ActionTrialSnapshot | null, nowMs: number): Detection[] {
  if (!snapshot || snapshot.status !== 'ready') return [...detections];
  const labels = new Map(snapshot.scores.filter(score => Number.isFinite(nowMs)
    && nowMs >= score.captureTimeMs && nowMs - score.captureTimeMs <= ACTION_SCORE_MAX_AGE_MS
    && score.detected.length).map(score => [score.trackId, `Nghi ${score.detected.map(kind => LABELS[kind]).join(' / ')} · thử`]));
  return detections.map(detection => detection.group === 'posture' && detection.trackId !== undefined && labels.has(detection.trackId)
    ? { ...detection, label: labels.get(detection.trackId)! } : detection);
}

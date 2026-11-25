import type { Detection } from './vision-base.ts';
import type { ActionTrialSnapshot } from './action-shadow-client.ts';
import { isFreshActionResult } from '../lib/ai/action-shadow.ts';

const LABELS = { falling: 'té ngã', running: 'chạy', fighting: 'đánh nhau' } as const;

/** Display copy only. Do not use trial labels for frame evidence or alerts. */
export function actionTrialOverlay(detections: readonly Detection[], snapshot: ActionTrialSnapshot | null, nowMs: number,
  nameForTrack: (trackId: number) => string | undefined = () => undefined): Detection[] {
  if (!snapshot || snapshot.status !== 'ready') return [...detections];
  const actions = new Map(snapshot.scores.filter(score => isFreshActionResult(score.captureTimeMs, nowMs)
    && score.detected.length).map(score => [score.trackId, new Set(score.detected)]));
  for (const fall of snapshot.fallConfirmations) {
    if (!isFreshActionResult(fall.captureTimeMs, nowMs)) continue;
    const kinds = actions.get(fall.trackId) ?? new Set<keyof typeof LABELS>();
    kinds.add('falling');
    actions.set(fall.trackId, kinds);
  }
  return detections.map(detection => {
    if (detection.group !== 'posture' || detection.trackId === undefined) return detection;
    const kinds = actions.get(detection.trackId);
    if (!kinds) return detection;
    const person = nameForTrack(detection.trackId);
    return { ...detection, label: `Nghi ${[...kinds].map(kind => LABELS[kind]).join(' / ')} · thử${person ? ` · ${person}` : ''}` };
  });
}

import type { ActionTrialSnapshot } from './action-shadow-client.ts';
import { ACTION_SHADOW_MODEL } from './pose-assets.ts';
import { isFreshActionResult } from '../lib/ai/action-shadow.ts';
import type { BehaviorEvent, FrameObservation } from '../lib/ai/decision-engine.ts';

export type FallAlert = Omit<BehaviorEvent, 'behavior' | 'confidenceBasis'> & {
  behavior: 'falling';
  confidenceBasis: 'fall_trial_score' | 'fall_floor_pose';
};

export function confirmedFallAlert(snapshot: ActionTrialSnapshot | null, observation: FrameObservation, lastEpisode: number) {
  const { frame } = observation;
  if (snapshot?.status !== 'ready' || snapshot.fallPreview || snapshot.fallModel === 'v2' || !snapshot.summary || frame.status !== 'fresh' || frame.discontinuity
    || observation.quality.compromised) return null;
  const episode = snapshot.summary.events.falling;
  if (episode <= lastEpisode) return null;

  const fall = snapshot.fallConfirmations.find(item => item.episode === episode
    && isFreshActionResult(item.captureTimeMs, frame.captureTime)
    && observation.people.some(person => person.trackId === item.trackId));
  if (!fall) return null;

  const event: FallAlert = {
    behavior: 'falling', cameraId: observation.cameraId, trackId: fall.trackId, level: 'danger',
    label: `Cảnh báo thử nghiệm: nghi té ngã · người #${fall.trackId}`,
    confidence: fall.nearFloor ? null : fall.probability,
    confidenceBasis: fall.nearFloor ? 'fall_floor_pose' : 'fall_trial_score',
    reason: fall.nearFloor ? 'Cùng một người hạ thấp nhanh rồi giữ tư thế nằm sát sàn.'
      : 'Chuỗi tư thế và chuyển động ngã đủ điều kiện xác nhận của mô hình thử nghiệm.',
    frameId: frame.frameId, mediaTime: frame.mediaTime, captureTime: frame.captureTime,
    modelVersion: ACTION_SHADOW_MODEL.sha256, configVersion: observation.configVersion,
    incidentKey: `${observation.cameraId}|falling|${fall.trackId}|${fall.episode}`,
    reminder: false,
  };
  return { event, episode: fall.episode };
}

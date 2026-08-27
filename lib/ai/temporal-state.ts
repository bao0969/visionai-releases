export type PostureState = 'unknown' | 'standing' | 'sitting' | 'bending' | 'squatting';

export type PostureObservation = Readonly<{
  posture: PostureState;
  confidence: number;
  observedAt: number;
}>;

export type TemporalPostureState = Readonly<{
  trackId: number;
  confirmed: PostureState;
  transitioning: boolean;
  observations: readonly PostureObservation[];
  lastObservedAt: number | null;
}>;

const WINDOW_SIZE = 5;
const REQUIRED_VOTES = 3;
const MIN_CONFIDENCE = 0.5;

export function createPostureState(trackId: number): TemporalPostureState {
  if (!Number.isInteger(trackId) || trackId < 0) throw new RangeError('trackId phải là số nguyên không âm.');
  return { trackId, confirmed: 'unknown', transitioning: false, observations: [], lastObservedAt: null };
}

export function updatePostureState(
  previous: TemporalPostureState,
  observation: PostureObservation,
): TemporalPostureState {
  if (!Number.isFinite(observation.observedAt) || observation.observedAt < 0
      || !Number.isFinite(observation.confidence) || observation.confidence < 0 || observation.confidence > 1) {
    throw new RangeError('Posture observation không hợp lệ.');
  }
  if (previous.lastObservedAt !== null && observation.observedAt < previous.lastObservedAt) return previous;

  const normalized = observation.confidence >= MIN_CONFIDENCE
    ? observation
    : { ...observation, posture: 'unknown' as const };
  const observations = [...previous.observations, normalized].slice(-WINDOW_SIZE);
  const votes = new Map<PostureState, number>();
  for (const item of observations) votes.set(item.posture, (votes.get(item.posture) || 0) + 1);
  const winner = [...votes.entries()].sort((left, right) => right[1] - left[1])[0];
  const confirmed = winner && winner[1] >= REQUIRED_VOTES ? winner[0] : previous.confirmed;
  const latest = observations.at(-1)?.posture || 'unknown';
  const transitioning = previous.confirmed !== 'unknown'
    && latest !== 'unknown'
    && latest !== previous.confirmed
    && confirmed === previous.confirmed;

  return {
    trackId: previous.trackId,
    confirmed,
    transitioning,
    observations,
    lastObservedAt: observation.observedAt,
  };
}

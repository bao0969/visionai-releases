export type ModelIdentity = Readonly<{ name: string; version: string }>;

export type ReviewPrediction = Readonly<{
  label: string;
  confidence: number;
  threshold: number;
}>;

export type FeedbackVerdict = 'correct' | 'wrong' | 'unsure';
export const FEEDBACK_REASONS = [
  'wrong_class', 'false_positive', 'missed_person_association', 'posture_wrong',
  'phone_wrong', 'weapon_wrong', 'behavior_wrong', 'occlusion', 'bad_image', 'other',
  // Says what a confirmation actually is. Every other value names a defect, so a
  // "correct" verdict had nothing true to carry and the exporter would have had
  // to invent one — 'other' on a confirmed prediction reads as an unexplained
  // complaint about a sample nobody complained about.
  'confirmed_correct',
  // Legacy values remain valid so existing locally stored reviews still load.
  'false_alarm', 'missed_detection', 'wrong_label', 'wrong_posture', 'poor_evidence',
] as const;
export type FeedbackReason = typeof FEEDBACK_REASONS[number];
export type ReviewFeedback = Readonly<{
  verdict: FeedbackVerdict;
  reasons: readonly FeedbackReason[];
  note?: string;
  correctedLabel?: string;
}>;

export type ReviewSignals = Readonly<{
  modelLabels?: readonly string[];
  transient?: boolean;
  posture?: 'normal' | 'abnormal' | 'unknown';
}>;

export type ReviewSample = Readonly<{
  eventId: string;
  cameraId: string;
  observedAt: string;
  model: ModelIdentity;
  prediction: ReviewPrediction;
  signals?: ReviewSignals;
  feedback?: ReviewFeedback;
}>;

export type HardExampleReason =
  | 'near_threshold'
  | 'model_disagreement'
  | 'transient_object'
  | 'abnormal_posture'
  | 'user_false_alarm';

export type PhoneUseSignals = Readonly<{
  phoneDetection: number;
  personAssociation: number;
  wristProximity: number;
  temporalPersistence: number;
  poseConfidence: number;
  headAttention: number | null;
}>;

export type PhoneBehaviorResult = Readonly<{
  type: 'using_phone' | 'phone_detected' | 'uncertain';
  usingPhone: boolean;
  confidence: number;
  components: PhoneUseSignals;
}>;

function probability(value: number, name: string) {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError(`${name} phải nằm trong [0,1].`);
  return value;
}

/**
 * Candidate fusion for shadow evaluation only. The weights/cutoffs are explicit
 * and testable, but NOT calibrated for production until a reviewed validation
 * set is available. Production alerts must not call this helper yet.
 */
export function scorePhoneUse(signals: PhoneUseSignals): PhoneBehaviorResult {
  const phone = probability(signals.phoneDetection, 'phoneDetection');
  const association = probability(signals.personAssociation, 'personAssociation');
  const wrist = probability(signals.wristProximity, 'wristProximity');
  const persistence = probability(signals.temporalPersistence, 'temporalPersistence');
  const pose = probability(signals.poseConfidence, 'poseConfidence');
  const attention = signals.headAttention === null ? null : probability(signals.headAttention, 'headAttention');

  if (phone < 0.35 || association < 0.35 || pose < 0.35) {
    return { type: 'uncertain', usingPhone: false, confidence: Math.min(phone, association, pose), components: signals };
  }

  const components = [phone, association, wrist, persistence, pose, ...(attention === null ? [] : [attention])];
  const confidence = Number(Math.pow(components.reduce((product, value) => product * Math.max(value, 1e-6), 1), 1 / components.length).toFixed(4));
  const usingPhone = wrist >= 0.5 && persistence >= 0.5 && confidence >= 0.7;
  return {
    type: usingPhone ? 'using_phone' : 'phone_detected',
    usingPhone,
    confidence,
    components: signals,
  };
}

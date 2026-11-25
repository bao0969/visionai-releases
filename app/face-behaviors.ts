import { DEFAULT_DECISION_OPTIONS, type DecisionState, type KnifeObservation, type PhoneObservation } from '../lib/ai/decision-engine.ts';
import { postureOf, type Detection } from './vision-base.ts';

export type LiveFacePerson = Readonly<{ trackId: number; profileId: string | null; behavior: string }>;

export function currentFaceBehavior(
  person: Detection,
  overlayLabel: string,
  decision: DecisionState,
  phones: readonly PhoneObservation[],
  knives: readonly KnifeObservation[],
  intrusionTrackIds: readonly number[],
) {
  const trackId = person.trackId;
  if (trackId === undefined) return '';
  const labels: string[] = [];
  if (overlayLabel !== person.label) labels.push(overlayLabel);
  const knife = decision.knifeHold.tracks.get(trackId);
  if (knife && knife.unknownSince === null && knife.heldMs >= DEFAULT_DECISION_OPTIONS.knifeConfirmMs
    && knives.some((item) => item.ownerTrackId === trackId && item.association === 'held_candidate')) labels.push('Cầm dao');

  const heldPhone = phones.some((item) => item.ownerTrackId === trackId && item.association === 'held_candidate');
  const phone = decision.phoneHold.tracks.get(trackId);
  if (heldPhone && phone && phone.unknownSince === null && phone.heldMs >= DEFAULT_DECISION_OPTIONS.phoneConfirmMs) {
    labels.push(decision.phoneBasis.get(trackId) === 'desk-assumed' ? 'Cầm điện thoại tại bàn' : 'Ngồi cầm điện thoại');
  } else if (heldPhone) {
    labels.push('Có dấu hiệu cầm điện thoại');
  }
  if (overlayLabel === person.label && postureOf(person) !== 'unknown' && !labels.includes('Ngồi cầm điện thoại')) {
    labels.push(postureOf(person) === 'sitting' ? 'Ngồi' : 'Đứng');
  }
  if (intrusionTrackIds.includes(trackId)) labels.push('Trong vùng giám sát');
  return labels.join(' · ') || 'Chưa rõ hành vi';
}

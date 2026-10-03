/**
 * Turn raw per-frame detections into the `FrameObservation` the decision engine
 * consumes.
 *
 * Shared by the live loop in app/page.tsx and the replay harness in
 * lib/replay/replay.ts, which is the whole point: a benchmark that builds its
 * observations differently from production measures a different system. Anything
 * that grades evidence — which person a phone belongs to, whether "held" is
 * supportable, what a posture confidence means — belongs here rather than in
 * either caller.
 */

import {
  associateKnivesToPeople,
  associatePhonesToPeople,
  objectEvidenceKey,
  postureOf,
  type Detection,
} from '../../app/vision.ts';
import { postureAgreement, type PostureStabilizerState } from './posture-stabilizer.ts';
import type { KnifeObservation, PersonObservation, PhoneObservation } from './decision-engine.ts';

/** People as the decision engine sees them: an identity, how sure we are a person
 * is there, and how consistent their posture has been. The last two are separate
 * numbers because they measure different things. */
export function describePeople(
  people: readonly Detection[],
  stabilizer: PostureStabilizerState,
): PersonObservation[] {
  return people
    .filter((person) => person.trackId !== undefined)
    .map((person) => ({
      trackId: person.trackId as number,
      detectionScore: person.score,
      posture: postureOf(person),
      postureAgreement: postureAgreement(stabilizer, person.trackId as number).agreement,
    }));
}

/** Grade each phone against the people in frame.
 *
 * `held_candidate` is the strongest claim bbox geometry supports, and is named as
 * a candidate for that reason: there is no pose model in this app, so "the phone
 * is in that person's hand" is an inference from box overlap, not an observation
 * of a hand. A phone attributed to a person whose track is unknown stays at
 * `near_person`, because a timer cannot be keyed on an identity we do not have. */
export function describePhones(
  phones: readonly Detection[],
  people: readonly Detection[],
): PhoneObservation[] {
  const owners = associatePhonesToPeople([...phones], [...people]);
  const ownerByPhone = new Map(owners.map((owner) => [owner.phone, owner]));
  return phones.map((phone) => {
    const owner = ownerByPhone.get(phone);
    const trackId = owner?.person.trackId;
    return {
      score: phone.score,
      association: owner ? (trackId === undefined ? 'near_person' : 'held_candidate') : 'visible_only',
      ownerTrackId: trackId ?? null,
    };
  });
}

export function describeKnives(
  knives: readonly Detection[],
  people: readonly Detection[],
): KnifeObservation[] {
  return associateKnivesToPeople([...knives], [...people]).map((item) => {
    const trackId = item.person?.trackId;
    return {
      score: item.object.score,
      association: item.association === 'held_candidate' && trackId !== undefined
        ? 'held_candidate'
        : item.person
          ? 'near_person'
          : 'visible_only',
      ownerTrackId: trackId ?? null,
      evidenceKey: item.evidenceKey || objectEvidenceKey(item.object, 'knife'),
      box: { x1: item.object.x1, y1: item.object.y1, x2: item.object.x2, y2: item.object.y2 },
    };
  });
}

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
import { handEvidence, type HandPoint } from './hand-evidence.ts';
import { postureAgreement, type PostureStabilizerState } from './posture-stabilizer.ts';
import type { KnifeObservation, PersonObservation, PhoneObservation } from './decision-engine.ts';

/** People as the decision engine sees them: an identity, how sure we are a person
 * is there, and how consistent their posture has been. The last two are separate
 * numbers because they measure different things. */
export function describePeople(
  people: readonly Detection[],
  stabilizer: PostureStabilizerState,
  /** Name of a recognised enrolled person on this track, if any. */
  knownNameOf: (trackId: number) => string | undefined = () => undefined,
): PersonObservation[] {
  return people
    .filter((person) => person.trackId !== undefined)
    .map((person) => ({
      trackId: person.trackId as number,
      detectionScore: person.score,
      posture: postureOf(person),
      postureAgreement: postureAgreement(stabilizer, person.trackId as number).agreement,
      // Only while recognition has no answer from the box alone: a pose verdict
      // (sitting, standing, or torso-not-upright) always wins over the setting.
      deskAssumedSitting: person.deskAssumedSitting === true && postureOf(person) === 'unknown'
        && person.postureSource === 'box',
      ...(knownNameOf(person.trackId as number) ? { knownName: knownNameOf(person.trackId as number) } : {}),
    }));
}

/** A tracked person's visible hand points from a recent pose run, or null. */
export type HandsForTrack = (trackId: number) => readonly (readonly HandPoint[])[] | null;

/** A held object the box rule did not attach to anyone, but that sits in a
 * tracked person's visible hand (a phone low on the lap, a knife held out to
 * the side). */
function ownerByHand(object: Detection, people: readonly Detection[], handsFor?: HandsForTrack) {
  if (!handsFor) return null;
  for (const person of people) {
    if (person.trackId === undefined) continue;
    if (handEvidence(object, handsFor(person.trackId), person) === 'in-hand') return person;
  }
  return null;
}

/** Grade each phone against the people in frame.
 *
 * `held_candidate` starts as box geometry: the phone sits in the upper part of
 * a person box. Where the pose worker has seen that person's hands recently,
 * they decide (lib/ai/hand-evidence.ts): both hands visible and away from the
 * phone demotes it to `near_person`, and a phone in a visible hand is held even
 * outside the box rule's region. A phone attributed to a person whose track is
 * unknown stays at `near_person`, because a timer cannot be keyed on an
 * identity we do not have. */
export function describePhones(
  phones: readonly Detection[],
  people: readonly Detection[],
  handsFor?: HandsForTrack,
): PhoneObservation[] {
  const owners = associatePhonesToPeople([...phones], [...people]);
  const ownerByPhone = new Map(owners.map((owner) => [owner.phone, owner.person]));
  return phones.map((phone) => {
    const boxOwner = ownerByPhone.get(phone) ?? null;
    const evidence = boxOwner?.trackId !== undefined && handsFor && boxOwner
      ? handEvidence(phone, handsFor(boxOwner.trackId), boxOwner)
      : 'unknown';
    const owner = boxOwner ?? ownerByHand(phone, people, handsFor);
    const trackId = owner?.trackId;
    return {
      score: phone.score,
      association: !owner
        ? 'visible_only'
        : trackId === undefined || evidence === 'away' ? 'near_person' : 'held_candidate',
      ownerTrackId: trackId ?? null,
    };
  });
}

export function describeKnives(
  knives: readonly Detection[],
  people: readonly Detection[],
  handsFor?: HandsForTrack,
): KnifeObservation[] {
  return associateKnivesToPeople([...knives], [...people]).map((item) => {
    let person = item.person;
    let held = item.association === 'held_candidate';
    if (person?.trackId !== undefined && handsFor) {
      const evidence = handEvidence(item.object, handsFor(person.trackId), person);
      if (evidence === 'away') held = false;
      else if (evidence === 'in-hand') held = true;
    }
    if (!held) {
      const byHand = ownerByHand(item.object, people, handsFor);
      if (byHand) {
        person = byHand;
        held = true;
      }
    }
    const trackId = person?.trackId;
    return {
      score: item.object.score,
      association: held && trackId !== undefined
        ? 'held_candidate'
        : person
          ? 'near_person'
          : 'visible_only',
      ownerTrackId: trackId ?? null,
      evidenceKey: item.evidenceKey || objectEvidenceKey(item.object, 'knife'),
      box: { x1: item.object.x1, y1: item.object.y1, x2: item.object.x2, y2: item.object.y2 },
    };
  });
}

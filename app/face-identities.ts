import { FACE_MODELS } from './desktop-face-assets.ts';
import { boxArea, boxIntersection, normalizeFaceVector, type FaceBox } from './face-geometry.ts';
import type { FaceScan } from './desktop-face-protocol.ts';
import { createPersonTracker, updatePersonTracker } from '../lib/ai/person-tracker.ts';

export const MAX_FACE_PROFILES = 50;
export const FACE_NAME_LIMIT = 48;
export const FACE_SAMPLES = 3;
export const FACE_MATCH_MAX_AGE_MS = 4_000;
export const FACE_STORAGE_KEY = 'visionai.face-profiles.v1';

export type FaceProfile = Readonly<{ id: string; name: string; vectors: readonly (readonly number[])[] }>;
export type FacePerson = FaceBox & Readonly<{ trackId: number }>;
export type VisibleFace = Readonly<{ trackId: number; box: FaceBox; profileId: string | null }>;
const MODEL_VERSION = FACE_MODELS.recognizer.sha256;

export function cleanFaceName(value: string) {
  return value.trim().replace(/\s+/g, ' ').normalize('NFC');
}

export function faceSimilarity(a: readonly number[], b: readonly number[]) {
  return a.reduce((total, value, index) => total + value * b[index], 0);
}

export function matchFace(vector: readonly number[], profiles: readonly FaceProfile[]): FaceProfile | null {
  let best: FaceProfile | null = null;
  let bestScore = -1;
  let secondScore = -1;
  for (const profile of profiles) {
    const score = Math.max(...profile.vectors.map((sample) => faceSimilarity(vector, sample)));
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      best = profile;
    } else {
      secondScore = Math.max(secondScore, score);
    }
  }
  return bestScore >= 0.46 && bestScore - secondScore >= 0.12 ? best : null;
}

export function parseFaceProfiles(raw: string | null): readonly FaceProfile[] {
  if (!raw || raw.length > 2_000_000) return [];
  try {
    const data = JSON.parse(raw);
    if (data?.model !== MODEL_VERSION || !Array.isArray(data.profiles) || data.profiles.length > MAX_FACE_PROFILES) return [];
    const profiles = new Map<string, FaceProfile>();
    for (const entry of data.profiles) {
      if (typeof entry?.id !== 'string' || !/^[a-f\d-]{36}$/i.test(entry.id) || typeof entry.name !== 'string'
        || !Array.isArray(entry.vectors) || entry.vectors.length !== FACE_SAMPLES) continue;
      const name = cleanFaceName(entry.name);
      if (!name || name.length > FACE_NAME_LIMIT) continue;
      const vectors: number[][] = entry.vectors.flatMap((vector: unknown) => {
        if (!Array.isArray(vector) || !vector.every((value) => typeof value === 'number')) return [];
        const normalized = normalizeFaceVector(vector);
        return normalized ? [normalized] : [];
      });
      if (vectors.length === FACE_SAMPLES) profiles.set(entry.id, { id: entry.id, name, vectors });
    }
    return [...profiles.values()];
  } catch {
    return [];
  }
}

export function serializeFaceProfiles(profiles: readonly FaceProfile[]) {
  return JSON.stringify({ model: MODEL_VERSION, profiles });
}

function upperBox(person: FacePerson, fraction: number) {
  return { ...person, y2: person.y1 + (person.y2 - person.y1) * fraction };
}

/** A face needs one plausible owner and the owner needs one plausible face. */
export function associateFaceTracks<T extends { box: FaceBox }>(faces: readonly T[], people: readonly FacePerson[]) {
  const owners = new Map<number, T>();
  const multipleFaces = new Set<number>();
  for (const face of faces) {
    const x = (face.box.x1 + face.box.x2) / 2;
    const y = (face.box.y1 + face.box.y2) / 2;
    const candidates = people.filter((person) => {
      const upper = upperBox(person, 0.62);
      return x >= upper.x1 && x <= upper.x2 && y >= upper.y1 && y <= upper.y2
        && boxIntersection(face.box, person) >= boxArea(face.box) * 0.65;
    });
    if (candidates.length !== 1) continue;
    const { trackId } = candidates[0];
    if (owners.has(trackId)) multipleFaces.add(trackId);
    owners.set(trackId, face);
  }
  for (const trackId of multipleFaces) owners.delete(trackId);
  return owners;
}

/** Use consecutive face scans to confirm identities even when the body detector is idle. */
export class FaceTrackIdentities {
  private tracker = createPersonTracker();
  private identities = new Map<number, string>();
  private lastScan: number | null = null;

  clear() {
    this.tracker = createPersonTracker();
    this.identities.clear();
    this.lastScan = null;
  }

  observe(scan: FaceScan, profiles: readonly FaceProfile[], captureTime: number): VisibleFace[] | null {
    if (this.lastScan !== null && captureTime <= this.lastScan) return null;
    if (this.lastScan !== null && captureTime - this.lastScan > FACE_MATCH_MAX_AGE_MS) this.clear();
    this.lastScan = captureTime;
    this.tracker = updatePersonTracker(
      this.tracker, scan.faces.map(({ box }) => ({ ...box, score: 1 })), captureTime, FACE_MATCH_MAX_AGE_MS,
    );
    const matches = scan.faces.map((face) => face.vector ? matchFace(face.vector, profiles) : null);
    const counts = new Map<string, number>();
    for (const match of matches) {
      if (match) counts.set(match.id, (counts.get(match.id) ?? 0) + 1);
    }
    const next = new Map<number, string>();
    const faces = this.tracker.tracks.map(({ trackId }, index) => {
      const { box } = scan.faces[index];
      const match = matches[index];
      const crowded = scan.faces.some((other, j) => j !== index
        && boxIntersection(box, other.box) > 0.35 * Math.min(boxArea(box), boxArea(other.box)));
      let profileId: string | null = null;
      if (!crowded && match && counts.get(match.id) === 1) {
        if (this.identities.get(trackId) === match.id) profileId = match.id;
        next.set(trackId, match.id);
      }
      return { trackId, box, profileId };
    });
    this.identities = next;
    return faces;
  }
}

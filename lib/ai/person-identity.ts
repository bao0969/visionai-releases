/**
 * Who a tracked person is: by face when one is seen, by clothing afterwards.
 *
 * 1. Face. Every usable face embedding of a track is compared with each
 *    enrolled person. A name is given only after FACE_CONFIRMATIONS matches of
 *    the same person inside FACE_WINDOW_MS, each above `faceThreshold` and
 *    ahead of every other enrolled person by `faceMargin`, with no match to
 *    someone else in between. One frame never names anyone.
 * 2. Appearance. While a track is named by face, its clothing signature (colour
 *    of the upper and lower body, see appearanceSignature) is stored for that
 *    person, in memory only, for `appearanceTtlMs` (default 12 h: "the same
 *    clothes today"). A later track whose face is not visible is given that
 *    name only when its own signature, averaged over several samples, matches
 *    one person clearly better than everyone else, and that person is not
 *    already being seen on another track. It is reported as appearance, with
 *    its score, never as a face match.
 * 3. A clearly seen face of nobody enrolled marks the track a stranger.
 *
 * This decides names for display and for alert text. It never raises an alert
 * on its own and never changes what counts as a behaviour.
 */

import { cosine } from './face-pipeline.ts';

export type KnownPerson = Readonly<{ id: string; name: string; embeddings: readonly ArrayLike<number>[] }>;

/** face: confirmed by face on this track. continuity: carried over from a
 * face-confirmed track that vanished a moment ago at the same place (occlusion,
 * tracker break). appearance: clothing alone, a guess reported as "có thể là". */
export type IdentitySource = 'face' | 'continuity' | 'appearance';

export type TrackIdentity = Readonly<{
  kind: 'known';
  personId: string;
  name: string;
  source: IdentitySource;
  /** Face: mean cosine of the confirming matches. Continuity/appearance: clothing similarity 0-1 (1 when unmeasured). */
  score: number;
  since: number;
  lastEvidenceAt: number;
  /** Set while the person may have changed during a crossing, an ambiguous
   * scan or a sudden change in appearance. Requires fresh face matches. */
  contested?: boolean;
}> | Readonly<{ kind: 'stranger'; since: number; lastEvidenceAt: number }>;

/** Colour histograms of the upper and lower body, each L1-normalised. */
export type AppearanceSignature = Readonly<{ upper: Float32Array; lower: Float32Array }>;

export type IdentityOptions = Readonly<{
  faceThreshold: number;
  faceMargin: number;
  strangerBelow: number;
  appearanceThreshold: number;
  appearanceMargin: number;
  appearanceTtlMs: number;
  handoffMs: number;
  /** Centre distance allowed for a handoff, in person-box heights. */
  handoffDistance: number;
  handoffMinSimilarity: number;
}>;

export const DEFAULT_IDENTITY_OPTIONS: IdentityOptions = {
  // SFace on LFW: 0.03% of different-person pairs reach 0.40, 2.3% of
  // same-person pairs fall below it. Two agreeing frames are required on top.
  faceThreshold: 0.40,
  faceMargin: 0.05,
  strangerBelow: 0.25,
  // Clothing alone, measured on GMDCSA-24 (four men in similar dark clothes,
  // reports/face-identity-20261125.md): at 0.94 / 0.15 about 85% of the guesses
  // it made named the right person, and it abstained on most clips. Good
  // enough for "có thể là", not for a name stated as fact.
  appearanceThreshold: 0.94,
  appearanceMargin: 0.15,
  appearanceTtlMs: 12 * 60 * 60 * 1000,
  handoffMs: 8_000,
  handoffDistance: 1.5,
  handoffMinSimilarity: 0.7,
};

export const FACE_CONFIRMATIONS = 2;
/** Clothing this unlike the clothing seen when the face named the track means
 * the track probably now follows someone else. */
const SWAP_SIMILARITY = 0.55;
export const FACE_WINDOW_MS = 10_000;
export const STRANGER_CONFIRMATIONS = 3;
export const APPEARANCE_MIN_SAMPLES = 3;
export const APPEARANCE_MIN_SPAN_MS = 1_000;
const APPEARANCE_TRACK_SAMPLES = 12;
const GALLERY_PER_PERSON = 40;

type FaceVote = { at: number; personId: string | null; score: number; stranger: boolean };
type Box = Readonly<{ x1: number; y1: number; x2: number; y2: number }>;
type TrackState = {
  votes: FaceVote[];
  lastFaceAt: number;
  appearance: { at: number; signature: AppearanceSignature }[];
  identity: TrackIdentity | null;
  box: Box | null;
  boxAt: number;
  contested: boolean;
  namedSignature: AppearanceSignature | null;
  /** Faces captured at or before this time do not count (the tracker may have swapped ids then). */
  holdSince: number;
  /** Tracks whose boxes touched this one at the last position update. */
  closeTo: Set<number>;
};
type Departed = { personId: string; name: string; box: Box; at: number; signature: AppearanceSignature | null };

export type FaceMatch = Readonly<{ personId: string | null; name: string | null; score: number; secondScore: number }>;
type FaceEvidence = Readonly<{ trackId: number; embedding: ArrayLike<number> }>;

function contestIdentity(state: TrackState): void {
  if (!state.contested) {
    state.votes = [];
    state.appearance = [];
    state.namedSignature = null;
  }
  state.contested = true;
}

/** Two boxes started or stopped touching: the box tracker can swap ids at either
 * moment, so earlier faces stop counting and a known name is held until two
 * faces captured after `at` agree again. */
function holdFaces(state: TrackState, at: number): void {
  if (at < state.holdSince) return;
  state.holdSince = Math.max(state.holdSince, at);
  state.votes = [];
  if (state.identity?.kind === 'known') state.contested = true;
  state.appearance = [];
  state.namedSignature = null;
}

function withdrawIdentity(state: TrackState): void {
  state.identity = null;
  state.votes = [];
  state.appearance = [];
  state.namedSignature = null;
  state.contested = true;
}

/** Best enrolled person for one embedding: each person's best enrolled sample. */
export function matchFace(embedding: ArrayLike<number>, people: readonly KnownPerson[]): FaceMatch {
  let best: { person: KnownPerson; score: number } | null = null;
  let second = -1;
  for (const person of people) {
    let score = -1;
    for (const sample of person.embeddings) score = Math.max(score, cosine(embedding, sample));
    if (!best || score > best.score) {
      if (best) second = Math.max(second, best.score);
      best = { person, score };
    } else second = Math.max(second, score);
  }
  return best ? { personId: best.person.id, name: best.person.name, score: best.score, secondScore: second }
    : { personId: null, name: null, score: -1, secondScore: -1 };
}

/** Bhattacharyya coefficient of two normalised histograms: 1 identical, 0 disjoint. */
export function histogramSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.sqrt(Math.max(0, a[i]) * Math.max(0, b[i]));
  return sum;
}

/** Upper body counts more: trousers are often dark and alike, and desks hide legs. */
export function appearanceSimilarity(a: AppearanceSignature, b: AppearanceSignature): number {
  return 0.65 * histogramSimilarity(a.upper, b.upper) + 0.35 * histogramSimilarity(a.lower, b.lower);
}

function meanSignature(samples: readonly AppearanceSignature[]): AppearanceSignature {
  const avg = (key: 'upper' | 'lower') => {
    const out = new Float32Array(samples[0][key].length);
    for (const s of samples) for (let i = 0; i < out.length; i += 1) out[i] += s[key][i] / samples.length;
    return out;
  };
  return { upper: avg('upper'), lower: avg('lower') };
}

export class PersonIdentityTracker {
  private people: readonly KnownPerson[] = [];
  private readonly tracks = new Map<number, TrackState>();
  private readonly gallery = new Map<string, { at: number; signature: AppearanceSignature }[]>();
  private departed: Departed[] = [];
  readonly options: IdentityOptions;

  constructor(options: Partial<IdentityOptions> = {}) {
    this.options = { ...DEFAULT_IDENTITY_OPTIONS, ...options };
  }

  /** Replace the enrolled set. Names given by a person who was removed are
   * withdrawn at once, and that person's clothing memory is dropped. */
  setPeople(people: readonly KnownPerson[]): void {
    this.people = people;
    const ids = new Set(people.map((p) => p.id));
    for (const id of [...this.gallery.keys()]) if (!ids.has(id)) this.gallery.delete(id);
    this.departed = this.departed.filter((d) => ids.has(d.personId));
    for (const state of this.tracks.values()) {
      if (state.identity?.kind === 'known' && !ids.has(state.identity.personId)) state.identity = null;
      state.votes = state.votes.filter((v) => v.personId === null || ids.has(v.personId));
    }
  }

  get enrolledCount(): number { return this.people.length; }

  private state(trackId: number): TrackState {
    let state = this.tracks.get(trackId);
    if (!state) {
      state = { votes: [], lastFaceAt: -Infinity, appearance: [], identity: null, box: null, boxAt: 0, contested: false, namedSignature: null,
        holdSince: -Infinity, closeTo: new Set() };
      this.tracks.set(trackId, state);
    }
    return state;
  }

  /** One usable face of a track. Returns the per-frame match for diagnostics. */
  observeFace(trackId: number, embedding: ArrayLike<number>, at: number): FaceMatch {
    const match = matchFace(embedding, this.people);
    this.observeMatch(trackId, match, this.confidentPerson(match), at);
    return match;
  }

  /** All usable faces from one scan. A profile claimed by two people gives neither a vote. */
  observeFaces(samples: readonly FaceEvidence[], at: number): ReadonlySet<number> {
    const seenTracks = new Set<number>();
    const matches = samples.flatMap(({ trackId, embedding }) => {
      const known = this.tracks.get(trackId);
      if (!Number.isFinite(at) || at <= Math.max(known?.lastFaceAt ?? -Infinity, known?.holdSince ?? -Infinity) || seenTracks.has(trackId)) return [];
      seenTracks.add(trackId);
      const match = matchFace(embedding, this.people);
      return [{ trackId, match, personId: this.confidentPerson(match) }];
    });
    const counts = new Map<string, number>();
    for (const { personId } of matches) {
      if (personId) counts.set(personId, (counts.get(personId) ?? 0) + 1);
    }
    const blocked = new Set<number>();
    for (const [trackId, state] of this.tracks) {
      if (state.identity?.kind !== 'known' || (counts.get(state.identity.personId) ?? 0) < 2) continue;
      withdrawIdentity(state);
      state.lastFaceAt = Math.max(state.lastFaceAt, at);
      blocked.add(trackId);
    }
    for (const { trackId, match, personId } of matches) {
      if (personId && (counts.get(personId) ?? 0) > 1) {
        const state = this.state(trackId);
        withdrawIdentity(state);
        state.lastFaceAt = at;
        blocked.add(trackId);
      } else {
        this.observeMatch(trackId, match, personId, at);
      }
    }
    return blocked;
  }

  observeAmbiguousFace(trackId: number, at: number): void {
    const state = this.state(trackId);
    if (!Number.isFinite(at) || at <= state.lastFaceAt || at < state.holdSince) return;
    state.lastFaceAt = at;
    state.appearance = [];
    state.votes = [];
    contestIdentity(state);
    // Two faces in one crop while touching someone: either face may be in the
    // neighbour's crop too, so the neighbour's faces from this scan on do not count.
    for (const otherId of state.closeTo) {
      const other = this.tracks.get(otherId);
      if (other && at > other.lastFaceAt) holdFaces(other, at);
    }
  }

  private confidentPerson(match: FaceMatch): string | null {
    const { faceThreshold, faceMargin } = this.options;
    return match.score >= faceThreshold && match.score - match.secondScore >= faceMargin ? match.personId : null;
  }

  private observeMatch(trackId: number, match: FaceMatch, personId: string | null, at: number): void {
    const state = this.state(trackId);
    if (!Number.isFinite(at) || at <= Math.max(state.lastFaceAt, state.holdSince)) return;
    state.lastFaceAt = at;
    const stranger = personId === null && match.score < this.options.strangerBelow;
    if (state.identity?.kind === 'known' && (stranger || (personId !== null && state.identity.personId !== personId))) {
      withdrawIdentity(state);
    } else if (personId === null && state.identity?.kind !== 'stranger') {
      contestIdentity(state);
    }
    const previous = state.votes.at(-1);
    state.votes = previous?.personId === personId && previous.stranger === stranger
      ? state.votes.filter((v) => at - v.at <= FACE_WINDOW_MS) : [];
    state.votes.push({ at, personId, score: match.score, stranger });
    if (stranger && state.votes.length >= STRANGER_CONFIRMATIONS && this.people.length) {
      state.identity = { kind: 'stranger', since: state.identity?.kind === 'stranger' ? state.identity.since : at, lastEvidenceAt: at };
    }
    if (!personId || state.votes.length < FACE_CONFIRMATIONS) return;

    // Another current track may still hold this name if it was skipped in this scan.
    for (const [otherId, other] of this.tracks) {
      if (otherId === trackId || other.identity?.kind !== 'known' || other.identity.personId !== personId) continue;
      const conflictingFace = other.identity.source === 'face' && !other.contested
        && at - other.identity.lastEvidenceAt <= FACE_WINDOW_MS;
      withdrawIdentity(other);
      if (conflictingFace) {
        withdrawIdentity(state);
        return;
      }
    }
    const score = state.votes.reduce((sum, vote) => sum + vote.score, 0) / state.votes.length;
    const keep = state.identity?.kind === 'known' && state.identity.personId === personId && state.identity.source === 'face';
    state.identity = { kind: 'known', personId, name: match.name!, source: 'face', score,
      since: keep ? state.identity!.since : at, lastEvidenceAt: at };
    state.contested = false;
    const recent = state.appearance.filter((sample) => at - sample.at <= 2_000);
    if (recent.length) state.namedSignature = meanSignature(recent.map((sample) => sample.signature));
    this.rememberAppearance(state, personId, at);
  }

  /** One clothing sample of a track (taken whenever the person is visible). */
  observeAppearance(trackId: number, signature: AppearanceSignature, at: number, activeTrackIds: ReadonlySet<number>): void {
    const state = this.state(trackId);
    if (state.contested || state.closeTo.size > 0 || at <= state.holdSince) return;
    state.appearance.push({ at, signature });
    if (state.appearance.length > APPEARANCE_TRACK_SAMPLES) state.appearance.shift();
    const identity = state.identity;
    if (identity?.kind === 'known' && identity.source === 'face') {
      if (state.namedSignature && appearanceSimilarity(signature, state.namedSignature) < SWAP_SIMILARITY) {
        contestIdentity(state);
        return; // do not teach the gallery someone else's clothes
      }
      this.rememberAppearance(state, identity.personId, at);
      return;
    }
    if (identity?.kind === 'stranger' || (identity?.kind === 'known' && identity.source === 'continuity')) return;
    this.matchAppearance(trackId, state, at, activeTrackIds);
  }

  /** Where a track is now (every frame it is visible). A new, unnamed track
   * that appears where a named person vanished a moment ago takes their name. */
  observePosition(trackId: number, box: Box, at: number): void {
    const state = this.state(trackId);
    state.box = { x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2 };
    state.boxAt = at;
    for (const [otherId, other] of this.tracks) {
      if (other === state) continue;
      const touching = !!other.box && at - other.boxAt <= 500 && close(state.box, other.box);
      if (touching === state.closeTo.has(otherId)) continue;
      // Starting or stopping to touch (known or unknown person alike): ids can swap now.
      if (touching) { state.closeTo.add(otherId); other.closeTo.add(trackId); }
      else { state.closeTo.delete(otherId); other.closeTo.delete(trackId); }
      holdFaces(state, at);
      holdFaces(other, at);
    }
    if (state.contested || state.closeTo.size > 0 || state.identity) return;
    this.departed = this.departed.filter((d) => at - d.at <= this.options.handoffMs);
    if (!this.departed.length) return;
    const centre = (b: Box) => [(b.x1 + b.x2) / 2, (b.y1 + b.y2) / 2];
    const [cx, cy] = centre(box);
    const taken = this.namedElsewhere(trackId);
    const mine = state.appearance.length ? meanSignature(state.appearance.map((a) => a.signature)) : null;
    const near = this.departed.filter((d) => {
      if (taken.has(d.personId)) return false;
      const [dx, dy] = centre(d.box);
      const scale = Math.max(box.y2 - box.y1, d.box.y2 - d.box.y1, 1);
      return Math.hypot(cx - dx, cy - dy) <= this.options.handoffDistance * scale;
    }).map((d) => ({ d, similarity: mine && d.signature ? appearanceSimilarity(mine, d.signature) : null }));
    if (!near.length) return;
    near.sort((a, b) => (b.similarity ?? 0) - (a.similarity ?? 0));
    const [best, second] = near;
    if (best.similarity !== null && best.similarity < this.options.handoffMinSimilarity) return;
    // Two named people vanished at the same spot: only clothing can tell them apart.
    if (second && (best.similarity === null || second.similarity === null || best.similarity - second.similarity < 0.1)) return;
    state.identity = { kind: 'known', personId: best.d.personId, name: best.d.name, source: 'continuity',
      score: best.similarity ?? 1, since: at, lastEvidenceAt: at };
    // A clothing guess elsewhere for the same person gives way to the carried name.
    for (const [otherId, other] of this.tracks) {
      if (otherId !== trackId && other.identity?.kind === 'known' && other.identity.personId === best.d.personId
        && other.identity.source === 'appearance') other.identity = null;
    }
    this.departed = this.departed.filter((d) => d !== best.d);
  }

  private namedElsewhere(trackId: number): Set<string> {
    const taken = new Set<string>();
    for (const [otherId, other] of this.tracks) {
      if (otherId !== trackId && other.identity?.kind === 'known' && other.identity.source !== 'appearance') taken.add(other.identity.personId);
    }
    return taken;
  }

  private depart(state: TrackState) {
    const identity = state.identity;
    if (identity?.kind !== 'known' || identity.source === 'appearance' || state.contested || !state.box) return;
    this.departed = this.departed.filter((d) => d.personId !== identity.personId);
    this.departed.push({ personId: identity.personId, name: identity.name, box: state.box, at: state.boxAt,
      signature: state.appearance.length ? meanSignature(state.appearance.map((a) => a.signature)) : null });
  }

  private rememberAppearance(state: TrackState, personId: string, at: number) {
    const latest = state.appearance[state.appearance.length - 1];
    if (!latest || at - latest.at > 2_000) return;
    const list = this.gallery.get(personId) ?? [];
    if (list.length && list[list.length - 1].at === latest.at) return;
    list.push(latest);
    while (list.length > GALLERY_PER_PERSON) list.shift();
    this.gallery.set(personId, list);
  }

  private matchAppearance(trackId: number, state: TrackState, at: number, activeTrackIds: ReadonlySet<number>) {
    const samples = state.appearance;
    if (samples.length < APPEARANCE_MIN_SAMPLES || samples[samples.length - 1].at - samples[0].at < APPEARANCE_MIN_SPAN_MS) return;
    const mine = meanSignature(samples.map((s) => s.signature));
    // People already on screen under another track cannot also be this one.
    const taken = new Set<string>();
    for (const [otherId, other] of this.tracks) {
      // On screen now: in this face scan, or placed by the box tracker in the last half second
      // (the scan covers at most FACE_MAX_TARGETS people).
      const live = activeTrackIds.has(otherId) || (other.box !== null && at - other.boxAt <= 500);
      if (otherId !== trackId && live && other.identity?.kind === 'known') taken.add(other.identity.personId);
    }
    const scores: { personId: string; score: number }[] = [];
    for (const [personId, list] of this.gallery) {
      const fresh = list.filter((g) => at - g.at <= this.options.appearanceTtlMs);
      if (!fresh.length) continue;
      scores.push({ personId, score: Math.max(...fresh.map((g) => appearanceSimilarity(mine, g.signature))) });
    }
    scores.sort((a, b) => b.score - a.score);
    const [best, second] = scores;
    const ok = best && !taken.has(best.personId) && best.score >= this.options.appearanceThreshold
      && best.score - (second?.score ?? 0) >= this.options.appearanceMargin;
    if (!ok) {
      if (state.identity?.kind === 'known' && state.identity.source === 'appearance') state.identity = null;
      return;
    }
    const person = this.people.find((p) => p.id === best.personId);
    if (!person) return;
    const keep = state.identity?.kind === 'known' && state.identity.personId === best.personId;
    state.identity = { kind: 'known', personId: best.personId, name: person.name, source: 'appearance', score: best.score,
      since: keep ? state.identity!.since : at, lastEvidenceAt: at };
  }

  /** Every track that currently has a name or is marked a stranger. */
  identities(): [number, TrackIdentity][] {
    return [...this.tracks.keys()].flatMap((trackId) => {
      const identity = this.identityOf(trackId);
      return identity ? [[trackId, identity] as [number, TrackIdentity]] : [];
    });
  }

  identityOf(trackId: number): TrackIdentity | null {
    const state = this.tracks.get(trackId);
    const identity = state?.identity ?? null;
    if (identity?.kind === 'known' && state?.contested) return { ...identity, contested: true };
    return identity;
  }

  hasPosition(trackId: number): boolean {
    return !!this.tracks.get(trackId)?.box;
  }

  /** Drop tracks the person tracker no longer holds and clothing memory past its TTL. */
  retain(liveTrackIds: ReadonlySet<number>, at: number): void {
    for (const [id, state] of [...this.tracks]) {
      if (liveTrackIds.has(id)) continue;
      for (const otherId of state.closeTo) {
        const other = this.tracks.get(otherId);
        if (!other || !liveTrackIds.has(otherId)) continue;
        other.closeTo.delete(id);
        holdFaces(other, at);
      }
      this.depart(state);
      this.tracks.delete(id);
    }
    for (const [personId, list] of this.gallery) {
      const fresh = list.filter((g) => at - g.at <= this.options.appearanceTtlMs);
      if (fresh.length) this.gallery.set(personId, fresh); else this.gallery.delete(personId);
    }
  }

  /** Camera switch or tracker reset: track ids will be reissued. Clothing
   * memory of who was seen today survives; per-track evidence does not. */
  resetTracks(): void {
    // A tracker reset is exactly when one person gets a new id: let the next
    // track at the same place carry the name on.
    for (const state of this.tracks.values()) this.depart(state);
    this.tracks.clear();
  }

  /** Forget every clothing sample (e.g. on logout or a new day). */
  clearAppearanceMemory(): void { this.gallery.clear(); }
}

function close(a: Box, b: Box): boolean {
  const wa = a.x2 - a.x1, wb = b.x2 - b.x1;
  const inter = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const union = wa * (a.y2 - a.y1) + wb * (b.y2 - b.y1) - inter;
  const dx = Math.abs((a.x1 + a.x2) / 2 - (b.x1 + b.x2) / 2);
  const ha = a.y2 - a.y1, hb = b.y2 - b.y1;
  const dy = Math.abs((a.y1 + a.y2) / 2 - (b.y1 + b.y2) / 2);
  return inter / Math.max(union, 1) > 0.1 || (dx < 0.5 * Math.max(wa, wb) && dy < 0.5 * Math.max(ha, hb));
}

/** Short Vietnamese description for labels and alert text. */
export function describeIdentity(identity: TrackIdentity | null): string | null {
  if (!identity) return null;
  if (identity.kind === 'stranger') return 'Người lạ (khuôn mặt chưa đăng ký)';
  if (identity.contested) return null;
  if (identity.source === 'face') return `${identity.name} (nhận qua khuôn mặt)`;
  if (identity.source === 'continuity') return `${identity.name} (theo dõi liên tục từ lúc nhận ra khuôn mặt)`;
  return `có thể là ${identity.name} (giống trang phục ${Math.round(identity.score * 100)}%, chưa thấy mặt)`;
}

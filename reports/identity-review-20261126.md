# Independent review: multi-person face identity at main `6c61bd7` (2026-11-26)

Scope: `6c61bd7` "Withhold uncertain names during multi-person face scans"
(diff against `f910849`: `app/face-client.ts`, `app/face-worker.ts`,
`app/face-protocol.ts`, `lib/ai/person-identity.ts`). Read in a detached
worktree. **Nothing was changed on `main`.** Only synthetic embeddings and
geometry were used: no user photos, no enrolled profiles, no camera.

## Findings (each has a test that fails on `6c61bd7`)

| # | Path to a wrong or missing name | Severity | Test |
|---|---|---|---|
| R3 | **Wrong name after a swap.** Two named people touch. Votes cast *while touching* still count. If the tracker swaps ids as they part, one more face from an overlapping crop confirms the old name on the swapped track (here "Bình" on Ana's body), and the hold is lifted. | high | `R3 votes cast while still touching…` |
| R5 | **Same face, two crops, one of them "multiple".** `overlappingFaceTracks` only compares `faceRect`s. A crop that held two faces returns `ambiguous` with no rects, so a neighbour whose crop found one of those same faces votes with it. This is the tracker-level way into R3. | high | `R5 a face that also sits inside another person's multi-face crop…` |
| R2 | **Late worker result.** `lastFaceAt` only rejects results older than the track's last face. A capture taken *before* two people met, delivered after they met, counts as fresh evidence. One face after they separate then lifts the hold, instead of the two the design requires. | medium | `R2 a face captured before the crossing, delivered late…` |
| R4 / R4b | **Same person on two tracks via clothing and continuity.** (a) Continuity hand-off ignores names given by clothing (`namedElsewhere` skips `appearance`), so "có thể là Ana" and "Ana (theo dõi liên tục…)" show at once. (b) `matchAppearance` only excludes names on tracks in *this face scan* (at most 3), so a clothing guess reuses a name carried on a track the scan skipped. | medium | `R4 …`, `R4b …` |
| R1 | **Names never shown for two people sitting close.** `observePosition` contests on *every frame* the boxes touch. After two agreeing faces name them, the next frame clears the votes again. Couple on a sofa, both faces matching every second: both names shown in **8 of 161 frames**. | medium (usability: alerts lose names) | `R1 two named people sitting side by side…` |
| R6 | **Fallen person loses their own face.** The worker's "face outside body" rule requires the face centre in the top 65% of the body box. For a person lying on the floor (wide, short box) the head is often lower. The face is marked ambiguous, the track is contested, and `describeIdentity` returns null, so the **fall alert has no name**. | medium (falls) | `R6 a person lying on the floor keeps a usable face` (copies the worker rule; it is not exported) |
| R7 | **Enrolment and scans blocked by background faces.** `bestFace` returns `multiple` for *any* second detection, even before the size filter. A framed photo or a TV face behind the person blocks enrolment ("Chỉ để một người…") and makes every scan of that person ambiguous. | low–medium | covered by `competingFaces` in the reference fix |

Checked without finding a defect: duplicate claims in one scan (withdraws all
holders), generation/epoch checks for late results after a reset, clothing not
taught while contested, a marginal face not renewing a name, two-face
enrolment of two similar-size faces (blocked).

## Reproduce on main (tests only, no code change)

```bash
git worktree add --detach ../review-6c61bd7 6c61bd7 && cd ../review-6c61bd7
git apply <research-branch>/reports/identity-review-20261126/regression-tests-on-6c61bd7.patch
node --experimental-strip-types --test lib/ai/person-identity.review.test.ts app/face-protocol.review.test.ts
# 6c61bd7: 7 of 7 fail (R1 8/161 frames, R2, R3, R4, R4b, R5, R6)
```

## Reference fix (for Codex to take, adapt or ignore)

`reference-fix-on-6c61bd7.patch` applies cleanly to `6c61bd7`. With it, the
full web suite runs **1386 / 1387**: the one failure is the R6 test file that
copies the *old* worker rule on purpose, and that file is not part of the fix
patch. `tsc --noEmit` passes. Changes:

1. `person-identity.ts`: a per-track `holdSince` and `closeTo` set. When two
   boxes **start or stop** touching, both tracks are held: votes cleared, known
   names contested, and faces captured at or before that moment ignored (R1,
   R2, R3). It holds on change, not on every frame, so people sitting together
   are named once two fresh faces agree. An ambiguous crop also holds the tracks
   it touches (R3; the client must process ambiguous tracks before
   `observeFaces` in the same scan, or pass both to one call). Continuity
   clears clothing guesses of the same person (R4). The clothing exclusion uses
   every live track, not just the scanned ones (R4b).
2. `face-protocol.ts`: `seenFaces` (all rects of a multi-face crop) checked by
   `overlappingFaceTracks` (R5); `faceOutsideBody` lets a lying person's face
   lie anywhere in the box (R6); `competingFaces` ignores detections under half
   the largest face's width (R7). `face-worker.ts` uses all three. The worker
   part is typed and compiled but not run here: it needs the YuNet/SFace models
   and a camera, which belong to Codex's fake-camera run.

## Open, not covered by a test

- Two people sitting close often put both faces into each head crop, which
  gives `multiple` and leaves both unnamed even with the fix. Picking the face
  nearest the skeleton's nose inside the crop (the skeleton is already sent to
  the worker), and relying on `seenFaces` de-duplication, would keep them named.
- `observeAmbiguousFace` and `observeFaces` can recreate state for a track
  that `retain` has just dropped (a late result). It is harmless today, because
  the next `retain` removes it.

## Second pass: main `12f3805` "Keep face attribution stable through close crossings"

`12f3805` takes the reference fix with these changes: it processes ambiguous
tracks before `observeFaces`, drops results for tracks with no position, holds
the remaining track when a touching partner is dropped by the tracker, and
counts any face large enough to be recognised alone as competing. Full web
suite **1386 / 1386**, `tsc` clean. **All seven first-pass findings are fixed.**

One deliberate difference has a cost. `holdFaces` now marks **unnamed** tracks
`contested` too, and only a face clears that. A contested track takes no
clothing samples and no continuity hand-off. So it loses a name; it never gets
a wrong one. Both tests below pass on `6c61bd7` and on the reference fix, and
fail on `12f3805`:

| # | Case | 12f3805 |
|---|---|---|
| C1 | Ana (remembered in a red shirt) returns with her back to the camera, brushes past Bình once, then stays apart in red for 3 s. | never named by clothing; it needs a face first |
| C2 | Ana's track drops behind a cupboard, and her new track reappears at the same spot while Bình stands next to it for a moment. | no continuity name; it needs a face first |

In a home where people pass each other all the time, C1 effectively turns off
"recognise by clothing when the face is not visible" for most tracks. That was
part of the original request. Suggested middle ground: for an unnamed track,
`holdFaces` clears votes and sets `holdSince` but does not set `contested`.
`observeAppearance` already ignores samples at or before `holdSince` in
`12f3805`, so clothing seen while touching still does not count.

Also noted, not a defect: `competingFaces(faces, minUsableWidth)` treats a
background face of at least the usable width (60 px at enrolment) as a second
person even next to a 300 px face, so a large photo on the wall still blocks
enrolment. That errs on the private side, so it is a reasonable choice.

Reproduce: apply `second-pass-tests-on-12f3805.patch` on `12f3805`, then
`node --experimental-strip-types --test lib/ai/person-identity.review2.test.ts`.

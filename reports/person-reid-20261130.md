# Known people in a crowd: face + body re-identification (2026-11-30)

## What the owner asked

Recognise enrolled people continuously on the camera stream, by face and by body
(build and clothes), not from one snapshot, so that in a crowded scene the
enrolled people are still named, and are left out of the crowd warning.

## What was wrong before

`lib/ai/person-identity.ts` already named tracks by face (2 matches) and carried
names by clothing colour. In a crowd it effectively switched itself off:

- whenever two person boxes started or stopped touching, every face vote was
  dropped and a name was put under review ("đang xác nhận"); in a crowd boxes
  touch all the time, so two agreeing votes rarely accumulated;
- clothing colour was not sampled at all while boxes touched;
- one face worker run looked at 3 people;
- the crowd warning counted everybody, enrolled people included.

## What changed

| Part | Change |
| --- | --- |
| Model | OSNet-AIN x1.0 (MSMT17), 512-d body embedding, MIT, 8.7 MB, SHA-256 `f11a8fa8…` (`public/models/reid/`, `app/reid-assets.ts`, checked by `pnpm models:verify`). |
| Worker | `app/reid-worker.ts`: its own ONNX Runtime realm, WebGPU with a probe, multi-thread WASM fallback; batches up to 8 clean person crops every ≥450 ms. Crops more than 30% covered by someone in front (lower feet) are skipped (`frontOcclusion`). |
| Tracker | Body channel in `PersonIdentityTracker`: per-track mean of up to 12 clean crops; per-person body gallery = enrolment samples younger than 12 h + crops learned while the face names the track. New source `body`. One person, one track; a contact between two people is checked by body instead of wiping the evidence. |
| Enrolment | "Quay đăng ký 10 giây" (`app/enrollment-video.ts`): one person, ~25 frames; face samples (≤12) and body samples (≤16) with outliers dropped and the most different views kept. Several photos can be uploaded at once. |
| Storage | `known_body_embeddings` table: 512 float32 per sample, model id, capture time; ≤24 per person; deleted after 24 h, on model change and with the person. API accepts `bodyEmbeddings` (POST, PATCH). |
| Crowd warning | Counts only people not recognised (`isRecognised`: face, carried-on face, or body; not the clothing-colour guess, not a name under review). Text: "ít nhất N người chưa nhận ra, ngoài ra K người quen: …". |
| Face | Up to 5 people per face run (was 3). An unclear face (score between 0.25 and 0.40) no longer unsettles a name the body still confirms. |

Without the re-ID model (load failure) everything falls back to the previous behaviour.

## Thresholds, measured (GMDCSA-24)

158 clips, 4 men in similar dark clothes, 2,098 crops from the app's own COCO
detector, preprocessing as in the worker. Same protocol as the clothing-colour
measurement of 2026-11-25: gallery = one clip per person, probe = mean of 6
frames of every other clip, 40 draws (`person-reid-20261130/gmdcsa-grid-fine-and-crossing.json`).

| threshold / margin | right | wrong | precision |
| --- | ---: | ---: | ---: |
| 0.74 / 0.05 | 1,694 | 242 | 87.5% |
| 0.78 / 0.05 | 1,134 | 73 | 94.0% |
| **0.80 / 0.05 (shipped)** | **897** | **31** | **96.7%** |
| 0.82 / 0.05 | 658 | 9 | 98.7% |

Clothing colour at its shipped point (20 draws): 231 right / 40 wrong, 85%.
Per draw that is 11.6 right / 2.0 wrong; OSNet at 0.80 gives 22.4 right / 0.8
wrong, about twice the names with 40% of the wrong ones.

Contact check (simulated crossings, 20,000 draws): requiring the next clean crop
to reach 0.50 against the track's own body and beat the other person's by 0.03
keeps 95.8% of true continuations and misses 1.6% of swaps; an absolute
threshold of 0.60 would miss 18.8% of swaps.

Other constants: name dropped below 0.75 (hysteresis); a named track is
contested after 2 crops below 0.60 of its named body; a name is carried to a new
track only at ≥0.75 body similarity; a crop teaches the gallery only at ≥0.75 to
the body seen at naming; no body name when another live track scores within
0.05 for the same person.

## Desktop run (packaged app)

The packaged 0.2.22 build (this branch + the uncommitted desktop work in
`wt-desktop`, including the "Object has been destroyed" fix made there) was run
with Chromium's fake camera on a 95 s looped video made from GMDCSA-24
(`scripts/make_video.py`): 35 s of subject 4 alone, 30 s of a 2×2 mosaic
(subject 4 in another clip, same clothes, + 3 others), 30 s of a 3×2 mosaic
(6 people). The packaged local server ran on a test port with a throwaway data
folder and generated password (`scripts/run-server.mjs`); the window was driven
over DevTools (`scripts/drive.mjs`): log in, start the camera, "Quay đăng ký
10 giây", save, then read the panel and alerts every 2.5 s for 200 s.

| run | build | named in samples | "đang xác nhận" | crowd alerts | labels on the right person |
| --- | --- | ---: | ---: | --- | --- |
| 2 | first | 54/79 | 8 | — | yes |
| 3 | + unclear face does not unsettle | 70/79 | 0 | one "4 người chưa nhận ra" in the 2×2 (S4 lost after a scene cut); 3×2 alerts | **no**: in the 3×2 the name went to subject 1 (carried to a neighbour, then learned into the gallery) |
| 4 | + body-backed carry-over, learning gate, cross-track ambiguity | 60/67 | 0 | none in the 2×2 (3 strangers < 4); two 3×2 alerts "ít nhất 5 người chưa nhận ra, ngoài ra 1 người quen: Người thử S4" | yes, every 2×2/3×2 screenshot checked |

Run 4 enrolment took 12 face + 16 body samples. Body re-ID ran on WebGPU,
70-370 ms per batch. Offline, subject 4's crops in the mosaics score 0.86
median against the enrolment crops and every other person ≤0.69
(`scripts/score_tiles.py`). Raw logs: `person-reid-20261130/desktop-e2e.json`.

## Limits

- Body appearance is today's clothes. Enrolment body samples are used for 12 h;
  after that a person needs to be seen by face again (or re-enrolled).
- Not measured on the owner's cameras. GMDCSA-24 is 4 people; a household with
  identical uniforms or a twin will defeat the body path, which then abstains
  only if both are on screen.
- A scene cut (or a long full occlusion) loses the name for a few seconds until
  2-3 clean crops arrive; a crowd warning at exactly the threshold can fire in
  that gap.
- With a single enrolled person the margin to the second person is vacuous;
  the threshold (0.80) and the cross-track check carry the decision.

# GOLDEN CCTV EVALUATION READINESS REPORT

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](../docs/measurement-status.md).

Date: 2026-09-04
Starting HEAD: `18813115fe480c6096aa6468e44528997bc06c45`
Scope: posture, phone-use, and standalone knife detection only.

## Existing usable data

Repository evidence was inventoried across `datasets/`, `training/`, `reports/`, model manifests, tests, images, videos, annotations, and prior evaluator outputs. “Usable” below means usable for a reviewed target-camera golden evaluation, not merely present on disk.

### Posture

- Usable golden CCTV samples: **0**.
- Existing annotation-only metadata: 210,079 `standing` and 129,830 `sitting` AVA rows, spanning 299 source video IDs. These rows include normalized person boxes and person IDs.
- Positive/negative interpretation: posture is multiclass rather than binary; the rows comprise 210,079 standing and 129,830 sitting labels.
- Label quality: source AVA labels are all marked `unreviewed` in this repository.
- Camera-domain relevance: internet-video action annotations, not target office/Imou CCTV.
- Media availability: **0 local source images/video frames** for the AVA annotation rows; `media_path` is null.
- Bounding boxes: available in annotation metadata, but unusable without matching media.
- Track IDs: none. `person_id` exists, but there is no verified temporal track contract in the local data.
- Sequence labels: none usable. Timestamped annotation rows do not constitute reviewed continuous posture sequences.
- Provenance/license: AVA annotation research-use terms are recorded; underlying YouTube media is not redistributed and would require per-clip availability/usage review.
- Current measurable production metrics: **DATA_GAP**. No TP/FP/FN/TN, confusion matrix, state-flip, or per-track accuracy can be measured for the production posture path.
- Missing cases: target-camera standing, sitting, transitions, lower-body occlusion, partial body, distant people, unusual/high camera angles, multiple people, crossings, and stable tracks.

### Phone-use

- Usable golden CCTV samples: **0**.
- Existing annotation-only metadata: 542 `using_phone`, 4,392 `calling_phone`, and 3,508 AVA `hard-negatives` across train/validation metadata. `calling_phone` is not automatically equivalent to the production rule “sitting while holding/using a phone.”
- Positive/negative quality: all AVA rows are marked `unreviewed`; the hard-negative label is broad and not a reviewed binary `not_using_phone` label for this production behavior.
- Camera-domain relevance: internet video, not target office CCTV.
- Media availability: **0 local matching frames/clips**.
- Bounding boxes/person IDs: normalized person boxes and person IDs exist in metadata, but there are no local frames and no production phone-to-person outputs to score.
- Track IDs: none.
- Sequence labels: none usable for confirmation-duration or track-switch evaluation.
- Provenance/license: research-use annotations; underlying video licensing/availability is unresolved per clip.
- Current measurable production metrics: **DATA_GAP**. No reviewed binary ground truth exists for the active phone-use rule.
- Missing cases: true sitting-phone use, hand near face, unrelated handheld objects, visible phone not in use, multiple-person association, track switching, distant people, occlusion, and lighting variation.

### Knife

- Usable golden **real CCTV** samples: **0**.
- Existing labeled detector data: 668 images, 328 positive images, 340 hard-negative images, and 502 knife boxes.
  - Open Images stock domain: 569 images (229 positive, 340 hard-negative).
  - Simuletic synthetic CCTV-style domain: 99 positive images; no synthetic negative images in the assembled split.
  - Split counts: train 382 images / 301 boxes; validation 124 images / 90 boxes; test 162 images / 111 boxes.
- Label quality: object boxes are present. Open Images annotations have recorded provenance, but only 8 hard-negative assignments are explicitly marked `verified_negative`; synthetic labels are supplied by the dataset producer. This is sufficient for the existing stock/synthetic benchmark, not target-camera claims.
- Camera-domain relevance: Open Images is stock photography. Simuletic is synthetic CCTV-style imagery. Neither is real target-camera footage.
- Track IDs/sequence labels: none; data is still-image detection data.
- Provenance/license: Open Images annotations/images carry recorded CC attribution terms; Simuletic declares CC BY 4.0. Attribution and source records must be preserved. This does not remove the real-CCTV domain gap.
- Stock-domain metrics at the historical untouched test split:
  - Ultralytics: precision 0.668, recall 0.596, mAP50 0.625, mAP50-95 0.333.
  - Independent scorer at IoU ≥ 0.5 and confidence ≥ 0.25: TP 62, FP 33, FN 49, precision 0.653, recall 0.559.
  - 14 FP boxes across 6 of 100 stock hard-negative images at that historical operating point.
- CCTV metrics: **DATA_GAP**. No real-CCTV TP/FP/FN/TN or precision/recall/F1 is reported.
- Missing cases: real target-camera knives and negatives, small/far knives, partial blades, hand occlusion, low light, wide-angle views, motion blur, scissors, tools, metal objects, utensils, phone/remote-like shapes, and empty/normal office scenes.

## Golden annotation format

Added:

- `datasets/golden-cctv/schema.json`
- `datasets/golden-cctv/manifest.example.jsonl`
- `datasets/golden-cctv/README.md`

The reviewed JSONL contract supports:

- stable `sample_id`, `session_id`, and `video_id`;
- frame index and timestamp;
- behavior and reviewed ground-truth label;
- per-person `person_id`/`track_id` and person box for posture/phone;
- pixel-space knife boxes;
- camera/view, distance, occlusion, and lighting metadata;
- near-duplicate grouping, notes, error tags, provenance/license, reviewer, and review time;
- frozen prediction records with confidence in the same coordinate space.

The example is documentation only and must not be counted as evaluation data.

## Evaluator

Added `training/evaluate_golden_cctv.py` with tests in `tests/test_golden_cctv_evaluator.py`.

Capabilities:

- rejects unapproved, provenance-unsafe, malformed, or duplicate samples;
- returns `DATA_GAP` rather than zero-valued accuracy when a requested split has no reviewed records;
- phone: per-person TP/FP/FN/TN, precision/recall/F1, distance/occlusion/lighting breakdowns, per-track counts, and observed false-alert duration;
- posture: standing/sitting confusion matrix, per-class one-vs-rest metrics, per-track correctness, truth/prediction flip counts, and unstable prediction flips;
- knife: one-to-one IoU matching, TP/FP/FN and frame-level TN where meaningful, confidence-threshold sweeps, and distance/occlusion/lighting breakdowns;
- deterministic hard-positive/hard-negative manifests from reviewed errors.

No production threshold, model, alert timing, or behavior semantics changed. Threshold sweeps are an evaluation feature only and are prohibited on `final_test` by the evaluator.

## Leakage protections

The evaluator rejects any of the following across different splits:

- the same `video_id`;
- the same `session_id`;
- the same `near_duplicate_group`.

Policy:

- Development set: tooling, annotation iteration, and error analysis.
- Validation set: threshold/model-selection evidence only.
- Final golden test: sealed until one locked production configuration is evaluated.
- Keep adjacent frames and a full recording session in one split.
- Where possible, keep the same person and camera-day session in one split.
- Do not transfer mined final-test examples back into development/validation.
- A practical initial allocation is approximately 50% development, 25% validation, and 25% final test by recording session, while preserving condition coverage.

## Error mining

No current real-CCTV error manifest can be truthfully populated because there are zero reviewed real-CCTV samples with frozen production outputs. Existing stock aggregate results are retained as stock evidence; the two records in `reports/knife-hard-negative-review.json` came from a different Open Images model and are not treated as errors of the active detector.

Once reviewed predictions exist, the evaluator exports reproducible hard-positive/hard-negative rows with these recommended buckets.

### Hard-positive buckets

Posture:

- `standing_predicted_sitting`
- `sitting_predicted_standing`
- `transition_frame`
- `partial_body`
- `occluded_legs`
- `unusual_camera_angle`

Phone:

- missed true use under occlusion
- missed distant user
- multi-person owner-association miss
- track-switch interruption
- short but valid use event

Knife:

- `partial_knife`
- `small_object`
- `low_light`
- `hand_occlusion`
- far-distance knife
- blurred knife

### Hard-negative buckets

Posture:

- stable standing/sitting frames that generate transient flips
- furniture/body-crop confusers

Phone:

- `hand_near_face`
- `holding_unrelated_object`
- `phone_visible_not_used`
- `multiple_person_confusion`
- `track_switch`
- `distant_person`

Knife:

- `scissors`
- `tools`
- `metal_object`
- `kitchen_utensil`
- `phone_remote_shape`
- reflections/posters
- normal empty office scenes

## Exact user data required

The ranges below define an initial quantitative readiness set, not certification-level sample sizes. They are selected to provide multiple independent sessions and useful error slices while keeping manual review practical. Cases may overlap (for example, one distant low-light positive can satisfy several coverage buckets), but raw adjacent frames must not be counted as independent sessions.

### Posture

Provide **240–360 reviewed per-person frame annotations** from at least **12–18 independent clips across 6 or more recording sessions**:

- 80–120 standing observations;
- 80–120 sitting observations;
- 40–60 transition observations spanning before/during/after sit↔stand changes;
- 40–80 challenging observations covering partial body, occluded legs, distant people, and unusual/high camera angle;
- at least 30–50 multi-person observations and 10 or more continuous tracks long enough to measure state flips.

Each observation needs timestamp, person box, pseudonymous person/track ID, camera metadata, review record, and usage authorization.

### Phone

Provide **260–400 reviewed per-person observations** from at least **15–20 independent clips across 8 or more sessions**:

- 80–120 true `using_phone` observations, including sitting use at near/medium/far distance;
- 120–180 reviewed `not_using_phone` observations;
- within negatives, target 40–60 hand-near-face, 30–50 unrelated handheld-object, and 30–50 phone-visible-but-not-used cases;
- 40–60 multi-person observations, including at least 15 crossings/owner ambiguities;
- 20–30 track-switch or temporary-occlusion sequences;
- 30–50 distant-person cases.

Continuous clips should retain stable pseudonymous track IDs so confirmation delay and false-alert duration are measurable.

### Knife

Provide **300–450 reviewed real-CCTV frames** from at least **15–25 independent clips across 8 or more sessions**, with every knife annotated by a pixel bounding box:

- 100–150 positive frames, aiming for at least 120 distinct knife instances;
- 200–300 no-knife negatives;
- within positives: 30–50 small/far knives, 25–40 partially visible or hand-occluded knives, and 25–40 low-light/backlit examples;
- within negatives: 25–40 examples each of scissors, tools, metal objects, utensils, and phone/remote-like shapes, plus 50 or more normal/empty office frames;
- include wide-angle views and motion blur when representative of deployment.

For every behavior, assign split by recording session before tuning. Reserve approximately one quarter of sessions as untouched `final_test`. Do not tune on final-test outcomes.

## Verification

Final test/build results are recorded after the tooling and report are complete.

## Scope confirmation

- Production behavior output: unchanged.
- Confidence thresholds: unchanged.
- Models/retraining: none.
- Alert timing/behavior semantics: unchanged.
- RTSP files/branch: untouched.
- Turso adapter/persistence: untouched.
- Production schema/migrations: untouched; the added schema is offline evaluation-only.
- Secrets/credentials: none added.

## Verdict

**READY_FOR_USER_DATA.** Evaluation contracts, split guards, scoring, temporal diagnostics, and deterministic error mining are ready. Repository data is insufficient for real-CCTV posture, phone, or knife metrics, so no such metrics are fabricated.

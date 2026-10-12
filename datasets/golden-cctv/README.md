# Golden CCTV dataset contract

This directory defines the human-reviewed offline evaluation format for the active `posture`, `phone_use`, and `knife` paths. `manifest.example.jsonl` is a format example only; it is not evaluation data and its labels must not be reported as metrics.

## One JSON object per sample

Every row identifies one reviewed frame of one source video. The same frame may have separate rows for different behaviors. Required fields are defined in `schema.json` and enforced again by `training/evaluate_golden_cctv.py`:

- `sample_id`: stable unique sample identifier.
- `split`: `development`, `validation`, or `final_test`.
- `session_id`, `video_id`: stable recording groups used for leakage checks.
- `media_path`: image or video path. Keep original media outside Git when it contains private footage.
- `frame_index` (optional) and required `timestamp_ms`.
- `behavior`: `posture`, `phone_use`, or `knife`.
- `ground_truth`: reviewed observations. Knife observations require pixel bounding boxes. Posture/phone observations require a `person_id` or `track_id` and a person bounding box.
- `prediction`: model/rule outputs in the same coordinate space, each with confidence. Leave empty while annotating; populate from a frozen production-output capture before evaluation.
- `camera`: ID/view and distance, occlusion, lighting buckets.
- `near_duplicate_group`: segment/burst identifier grouping adjacent or near-identical frames.
- `error_tags`: optional controlled error categories.
- `notes`: free-form annotation clarification.
- `provenance`: source, license/authorization, and `usable: true`.
- `review`: approved reviewer identity and time. Unreviewed rows are rejected.

Bounding boxes are pixel-space `[x1,y1,x2,y2]` with ordered finite coordinates.

## Label guidance

Posture labels are `standing` and `sitting`. Transition frames should still receive the reviewer’s visible state and the `transition_frame` error tag. Do not infer an invisible lower body; tag `partial_body`/`occluded_legs`.

Phone labels are `using_phone` and `not_using_phone` per person. A visible phone on a desk, in a pocket, or held without active use is `not_using_phone`; describe ambiguous frames in notes and exclude unresolved annotations rather than forcing a label.

Knife labels are object boxes with label `knife`. Negative frames use an empty `ground_truth` array and should include confuser tags where relevant.

## Split policy

Assign splits before tuning and keep the final test sealed.

- Development: annotation/tool debugging and error analysis. May be inspected repeatedly.
- Validation: threshold/model-selection/calibration evidence only. May be evaluated repeatedly, but never merged with final test metrics.
- Final test: one locked production configuration and one planned evaluation. Do not inspect test errors during tuning.

`validate_dataset()` rejects any `video_id`, `session_id`, or `near_duplicate_group` appearing in more than one split. Therefore:

- an entire video belongs to one split;
- all adjacent frames/bursts from one sequence share a near-duplicate group and split;
- a recording session stays in one split, even across multiple videos;
- where possible, keep the same people and camera-day session in one split;
- do not randomly split frames from a clip;
- do not transfer mined final-test errors into development/validation.

Recommended allocation is by recording sessions, approximately 50% development, 25% validation, 25% final test. Coverage matters more than exact percentages; every behavior and major camera-condition bucket should exist in final test.

## Evaluation

For offline knife **box** capture, the default confidence comes from
`public/models/manifest.json` (currently 0.20), rather than knife-v1's old 0.45:

```text
python training/capture_predictions.py \
  --manifest datasets/golden-cctv/manifest.jsonl \
  --out datasets/golden-cctv/manifest-with-predictions.jsonl
```

An unreadable/invalid model manifest stops knife capture. Use `--model-manifest`
for another manifest or `--confidence` to select an explicit operating point.
For a validation sweep, capture at or below the lowest threshold being swept:
boxes discarded during capture cannot be recovered by the evaluator. For example,
`--confidence 0.10` retains candidates for a sweep starting at 0.10. Fix the final
threshold on validation before scoring final test.

This Python capture runs single-frame knife inference. It does not reproduce the
browser's person crops, multi-scan confirmation, person association or alert
timers. Report its results as box metrics; measure alerts and latency separately
by replaying the complete browser pipeline on held-out recording sessions.

```text
python training/evaluate_golden_cctv.py \
  --manifest datasets/golden-cctv/manifest-with-predictions.jsonl \
  --split validation \
  --thresholds 0.20,0.25,0.35,0.45,0.55 \
  --report reports/golden-cctv-validation.json \
  --errors reports/golden-cctv-validation-errors.jsonl
```

Threshold sweeps are permitted only on development/validation. For final test, provide exactly one previously locked threshold.

The evaluator reports:

- phone: per-person TP/FP/FN/TN, precision/recall/F1, condition breakdowns, per-track counts, and observed false-alert duration;
- posture: standing/sitting confusion, one-vs-rest metrics, per-track correctness, truth/prediction flips, and unstable prediction flips;
- knife: one-to-one IoU matching, frame-level TN where meaningful, threshold sweep, and distance/occlusion/lighting breakdowns;
- deterministic hard-positive/hard-negative error manifests.

## Error tags

Suggested posture tags: `standing_predicted_sitting`, `sitting_predicted_standing`, `transition_frame`, `partial_body`, `occluded_legs`, `unusual_camera_angle`.

Suggested phone tags: `hand_near_face`, `holding_unrelated_object`, `phone_visible_not_used`, `multiple_person_confusion`, `track_switch`, `distant_person`.

Suggested knife tags: `scissors`, `tools`, `metal_object`, `kitchen_utensil`, `phone_remote_shape`, `partial_knife`, `low_light`, `small_object`, `hand_occlusion`.

Error tags categorize reviewed evidence; they do not alter ground truth or production behavior.

## Privacy and provenance

Do not commit private CCTV media unless the owner explicitly authorizes repository storage. Manifests may reference local media paths. Record the legal basis/license in every row, minimize personally identifying notes, and use stable pseudonymous person IDs.

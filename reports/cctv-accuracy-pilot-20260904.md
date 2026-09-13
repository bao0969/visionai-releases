# Autonomous CCTV Accuracy Pilot — 2026-09-04 (resumed session)

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](../docs/measurement-status.md).

## Scope of this pass

Resumed from HEAD `2c6ac33f` after a provider interruption. Continued the
autonomous pilot: local-data discovery, independent-ground-truth-only
evaluation, and minimal-review-queue preparation for posture / phone_use /
knife, without asking the user to run commands.

## Data discovered locally

- `datasets/external/cctv-knife/Knife_Dataset/` — Simuletic synthetic
  CCTV-style knife-detection dataset (114 images, YOLO labels, CC-BY-4.0,
  license confirmed in `README.md`). **Used** — independent ground truth from
  the dataset's own official annotations (not derived from our production
  model).
- `datasets/extracted/kth/*.avi` — KTH action-recognition clips (walking,
  running, jogging, handwaving, handclapping, boxing; lab footage, gray
  background, fixed camera). **Rejected for posture/phone pilot**: this is
  not CCTV domain footage, has no standing/sitting ground truth (KTH labels
  are action categories, not postures), and its earlier candidate-metadata
  (`provenance.source: "user-supplied target-camera footage"`) was
  misleading/incorrect for this dataset — the placeholder candidates
  generated from it in an earlier interrupted run were deleted rather than
  carried forward as if they were valid pilot data.
- No mp4/mov/mkv/webm files exist anywhere in the repo or
  `C:\Users\DP-IT\Downloads` outside the repo. No phone-use footage/dataset
  of any kind was found locally.

## Fixes made to the existing toolchain

1. `training/ingest_cctv.py`: candidate output was being **overwritten**
   (`"w"` mode) on every invocation instead of accumulated. Fixed to append
   (`"a"` mode) so multiple ingest runs build one candidate pool. Covered by
   existing `tests/test_ingest_cctv.py` (47/47 pass).
2. `training/capture_predictions.py`: knife inference called
   `model.predict(..., imgsz=640, ...)` but the production knife ONNX model
   (`public/models/knife/model.onnx`, per `public/models/manifest.json`)
   requires `inputSize: 512`. Fixed to `imgsz=512` to match production
   exactly; without this fix every inference call raised
   `INVALID_ARGUMENT: Got invalid dimensions`.
3. Discovered and fixed a missing native dependency: `onnxruntime` failed
   to import (`DLL load failed`) until the Microsoft VC++ Redistributable
   was installed (`winget install Microsoft.VCRedist.2015+.x64`) — an
   environment fix, not a repo change.

## New tooling added

`training/offline_coco_adapter.py` — offline CLI replica of the exact
preprocessing/postprocessing math in `app/vision.ts`'s browser-only
posture/phone inference path (letterbox to 640, `/255` normalization,
`output0 [1,84,8400]` YOLOv8 COCO decode, same thresholds as
`loadManifest()`'s posture/phone override: person@0.30, person+cell_phone
@0.22). This exists solely as an evaluation aid since production posture/
phone inference has no server-side/CLI entry point; it does not change any
production code, model, or threshold. It reproduces person detection +
`inferCoarsePosture()`'s box-ratio heuristic faithfully. It deliberately does
**not** reproduce `classifyPhoneUse()`'s phone-to-person association logic
(non-trivial to port bit-for-bit) — phone-use samples get raw person/phone
boxes only and are flagged `needs_association_review` rather than guessing.
Verified working against a KTH test frame (person detected, correctly
letterboxed/scaled).

## Results

### Knife detector — ~~BENCHMARKED~~ → **LEAKED / DATA_GAP** (retracted 2026-09-11)

> **Retraction.** The numbers in this section are invalid and must not be
> quoted. They were measured on images the scored model had been trained on.
>
> - `public/models/knife/model.onnx` is byte-identical (SHA-256
>   `547df468…b70c6`) to `runs/detect/training/runs/knife-v1/weights/best.onnx`,
>   the model fitted on `datasets/yolo-knife/`.
> - `datasets/yolo-knife/` was built partly *from* this same 114-image
>   Simuletic sample (`HANDOFF_TRAINING.md`, "Dataset sources"). 99 of the 114
>   evaluation images are byte-identical to training images.
> - Per split, scored samples that were in training: **final_test 35/39 (90%)**,
>   validation 32/37 (86%), development 32/38 (84%). Only **4** of the 39
>   locked-test images were genuinely unseen.
>
> Why the original protocol missed it: `validate_dataset()` enforced that a
> `video_id`/`session_id`/`near_duplicate_group` cannot span two splits — which
> keeps the golden set honest *against itself* — but nothing compared the golden
> set against the model's own training corpus. Filename comparison would not
> have caught it either: dataset preparation renamed `Knife_scenario_1.png` to
> `cctv-<hash>.png`, so only content hashing reveals the overlap.
>
> Now enforced: `training/evaluate_golden_cctv.py` hashes every scored sample
> against `datasets/yolo-knife/images` by default and marks the run `LEAKED`
> instead of `BENCHMARKED`. Re-running all three splits reproduces the counts
> above (35/32/32). Covered by `tests/test_training_leakage.py`.
>
> Knife accuracy is a **DATA_GAP** until scored on images absent from
> `datasets/yolo-knife/`. Open Images holds unused `Knife`/`Kitchen knife`
> annotations and is the nearest clean source; it needs no new footage.

Source: Simuletic synthetic CCTV-style dataset, 114 images. Ground truth
from the dataset's own official YOLO annotations (not model-generated).
Split by `video_id` (each image = independent scenario), ratio ~34/33/33.
Production knife model (`public/models/knife/model.onnx`), production
threshold 0.45, IoU match 0.5 (same protocol as
`training/evaluate_golden_cctv.py`, which is already covered by
`tests/test_golden_cctv_evaluator.py`).

Retained below only as the record of what was originally reported. Every row
is contaminated; the "in training" column is what invalidates it.

| split | n | in training | TP | FP | FN | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|---|
| development | 38 | 32 (84%) | 28 | 2 | 4 | ~~0.933~~ | ~~0.875~~ | ~~0.903~~ |
| validation | 37 | 32 (86%) | (see `reports/knife-synthetic-val-evaluation.json`) | | | | | |
| ~~**final_test (locked, untouched)**~~ | 39 | **35 (90%)** | 32 | 0 | 3 | ~~1.000~~ | ~~0.914~~ | ~~0.955~~ |

"final_test (locked, untouched)" was untouched by *threshold tuning*, which is
what the locking protocol guarantees. It was not untouched by *training*.

Error mining (`reports/knife-synthetic-*-errors.jsonl`): all 6 dev + 3
final_test errors are `hard_positive` (missed detections / false negatives).
**Zero false positives** across all three splits at threshold 0.45 on this
dataset — consistent with the existing note in `app/vision.ts` that 0.45 was
deliberately chosen to trade recall for fewer false alarms.

Caveat (already documented in `app/vision.ts`'s comment above the knife
detector and unchanged by this pilot): this dataset is 100% synthetic
CCTV-angle photography, not real camera footage. These numbers characterize
the model's domain-transfer behavior on synthetic-but-CCTV-styled scenes;
they are **not** a substitute for validation on the actual deployed Imou
IPC-S42FP-D feed. Real-camera knife accuracy remains a genuine DATA_GAP.

### Posture — NO_TRUSTED_GROUND_TRUTH (DATA_GAP, unchanged this session)

No footage with independently-labeled standing/sitting ground truth was
found locally. KTH clips are action-recognition footage (walking/running/
boxing/etc.), not a posture dataset, and were correctly excluded rather than
mislabeled to force a metric. `training/offline_coco_adapter.py` is ready to
score posture the moment real reviewed footage exists (minimal review queue
below).

### Phone-use — NO_TRUSTED_GROUND_TRUTH (DATA_GAP, unchanged this session)

No phone-use footage or dataset was found anywhere locally (repo or
`Downloads`). Confirmed absent in this pass exactly as in the prior session.

## Minimal human review queue still required

To move posture and phone_use out of DATA_GAP, the smallest useful input is:

1. **Posture**: 40–60 short real-camera clips (or frames) that include at
   least a few genuinely seated people and a few genuinely standing people,
   at multiple distances/angles, ideally from the deployed Imou camera or a
   similar CCTV-style feed. These get run through `ingest_cctv.py` →
   `annotate_cctv.py` (human marks standing/sitting per person) →
   `training/offline_coco_adapter.py` or the browser runtime →
   `evaluate_golden_cctv.py`.
2. **Phone-use**: same, but with people visibly holding/using vs. not using
   a phone while sitting, since that is the only alerting case
   (`phoneUse.sitting` in `app/page.tsx`).
3. **Knife (optional, to close the remaining DATA_GAP)**: a handful of real
   CCTV-angle clips/frames with and without a visible knife, to validate the
   synthetic-to-real domain transfer the current numbers above cannot speak
   to.

No further automatic progress is possible on posture/phone without this
input — this is a genuine data blocker, not a code or tooling gap.

## Tests / build

- Python: 47/47 pass (`python -m unittest discover -s tests`, run with
  `PYTHONPATH=.` since the package has no installed entry point).
- Web: 156/156 pass (`pnpm run test:web`).
- TypeScript: `npx tsc --noEmit` clean.
- No `app/`, `lib/`, or other production TypeScript/JS was modified this
  session, so `pnpm run build:vercel` was not re-run (nothing in its
  dependency graph changed since the last verified pass at HEAD `2c6ac33f`).
- Working tree secret scan of all new files: none found.

## Not touched (per constraints)

- RTSP Physical Gate / `research/github-upgrades-20260903` branch: untouched.
- Turso persistence semantics: untouched.
- No production model, threshold, or inference code was modified — only
  offline evaluation tooling and its bugs.

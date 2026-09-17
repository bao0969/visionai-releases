# VisionAI knife-detector training handoff

> **SUPERSEDED.** `PROJECT_STATUS.md` is the source of truth, verified 2026-09-17.
> This file is kept as history. Do not trust its branches, SHAs, blockers or deployment
> state without checking Git, GitHub Actions and production first.

## LATEST LIVE STATUS — 2026-08-28 15:43 Asia/Bangkok (Hermes takeover from Codex — TRAINING COMPLETE, VERIFIED not just trusted)

This section supersedes older planning text below where values differ.

**Takeover note:** Hermes resumed this Codex-started job at 2026-08-28 15:39. Every claim below in this section was independently re-verified against the live filesystem/process table this session, not copied from Codex's prior note. Training was NOT restarted; no second training process was started; PID 16668 (Codex's original process) ran to natural completion under Hermes's monitoring (not killed).

**TRAINING FINISHED at 15:42.** Ran the full configured 30/30 epochs (did not early-stop — patience 8 was never triggered because mAP50-95 kept setting new highs through epoch 28). PID 16668 confirmed exited on its own (`tasklist /FI "PID eq 16668"` → "No tasks are running which match the specified criteria").

- **Best checkpoint: epoch 28** by Ultralytics' own fitness formula (`0.1*mAP50 + 0.9*mAP50-95`), independently recomputed from `results.csv` this session: fitness 0.4022, mAP50 **0.6774**, mAP50-95 **0.3716**, precision 0.7766, recall 0.6333. This is the epoch Ultralytics saved to `best.pt`.
- **Final epoch 30** (`last.pt`): mAP50 0.6062, mAP50-95 0.3520, precision 0.6838, recall 0.6444 — slightly worse than epoch 28 on mAP50-95, consistent with `best.pt != last.pt` being the correct choice here.
- **All of the above metrics are on the VALIDATION split (124 images), used only for checkpoint selection during training — NOT the untouched 162-image test split.**
- `runs/detect/training/runs/knife-v1/weights/best.pt` and `last.pt` both on disk, 6,217,514 bytes each (size dropped from the earlier ~16.7MB mid-run snapshot because Ultralytics strips optimizer state from final saved checkpoints), last modified 15:42.

**PHASE 4 — INDEPENDENT TEST-SET BENCHMARK: DONE.** Ran `best.pt` against the untouched 162-image test split (never seen in train or val). Full report: `reports/knife-model-benchmark.md`. Headline: **Precision 0.668, Recall 0.596, mAP50 0.625, mAP50-95 0.333**, 42.5ms/image CPU inference. Cross-checked with a second, independently-coded TP/FP/FN scorer (IoU≥0.5, conf≥0.25): 62 TP / 33 FP / 49 FN, agrees within expected tolerance. False positives on the 100 hard-negative test images (phone/bottle/scissors/fork/spoon): 14 boxes across 6 images (~6% of hard-negatives trigger a false knife alert at this threshold). **Known gap, stated honestly:** the requested 10-scenario breakdown (small/far knife, occlusion, office environment, low light, wide-angle, motion blur) is NOT computable from this dataset — it is 100% stock Open-Images-style photography with zero real CCTV/office footage and zero per-scenario tags. This is the same "no real camera data" gap already on record from the prior audit session (`reports/before-after.md`). Do not claim real-camera accuracy from these numbers.

- Scope remains **knife only; no gun training** — verified: `split_manifest.json` has zero gun references (grepped every assignment's JSON for "gun" → 0 hits across all 668 entries), `training/knife-dataset.yaml` names list is exactly `{0: knife}`.
- Current plan step: **3/5 — fine-tuning actively running, near completion.**
- Training process verified ALIVE and PROGRESSING (not hung): PID **16668**, CPU time increased from 5:30:05 to 5:31:03 over an 8-second wall-clock probe (two `tasklist /V` snapshots), memory 858MB→1074MB→974MB (GC breathing, consistent with live epochs). This is real, ongoing work — not a stale/zombie process.
- `runs/detect/training/runs/knife-v1/results.csv` verified on disk: **28 completed epochs** as of this check (29 data rows incl. header), config is 30 epochs/patience 8, so training is in its final 1-2 epochs or about to early-stop-evaluate.
- Best epoch so far by the metrics visible in `results.csv`: epoch 27 shows mAP50 0.66812 / mAP50-95 0.36626 (highest mAP50-95 in the visible log up to epoch 28); `best.pt` and `last.pt` both exist on disk (`runs/detect/training/runs/knife-v1/weights/`, 16,749,453 bytes each, last modified 15:38). Exact final best epoch/metrics MUST be re-read from `results.csv`/console output once training actually stops — do not treat this mid-run snapshot as final.
- Dataset re-verified from raw files this session (not trusted from notes alone):
  - `datasets/yolo-knife/images/{train,val,test}` file counts: **382 / 124 / 162** — matches manifest counts exactly.
  - `datasets/yolo-knife/labels/{train,val,test}` `.txt` counts: **382 / 124 / 162** — matches images 1:1, zero missing images or labels (verified via direct `Path.exists()` check on all 668 manifest entries: `missing image files: 0`, `missing label files: 0`).
  - All label files use only class index `0` (knife) — verified via `awk '{print $1}' | sort -u` across every train/val/test label file → output is exactly `0`.
  - All bbox coordinates verified in-range `(0,1]` for width/height and `[0,1]` for x/y center — **0 out-of-range boxes** across all label files.
  - No bbox smaller than relative area 0.0005 found — **0 tiny/degenerate boxes**.
  - Split-leakage check re-run directly on `split_manifest.json`'s 668 `assignments` entries, grouping by **both** `(source, image_id)` and `sha256` content hash: **0 entries appear in more than one split by either key**, and **0 duplicate sha256 values exist anywhere in the dataset** (train, val, and test are fully disjoint by content, not just by filename).
  - `kind`/`boxes` consistency verified: 0 entries labeled `positive` with 0 boxes, 0 entries labeled `hard_negative` with >0 boxes — the manifest's own bookkeeping is internally consistent.
  - Total: 668 images, 502 knife bbox (301 train + 90 val + 111 test), 340 hard negatives — confirmed exact match to Codex's original counts.
  - Some `hard-negative` source images are `.png` (Simuletic CCTV set), not `.jpg` — a naive JPEG-header corruption check on these initially misfired (0xFFD8 magic-bytes check applied to a PNG). Re-verified as valid PNG files (`\x89PNG\r\n\x1a\n` magic bytes, correct file sizes 1.3–1.5MB) — **not corrupt**. No genuinely corrupt files found in this session's check.
- Dataset sources: Open Images V7/V5/V6 official annotations/images (`Knife` + `Kitchen knife`) and the 114-image CC-BY-4.0 Simuletic CCTV knife sample mirrored at Hugging Face `syzenzz/cctv-knife-detection-dataset`.
- Dataset paths: generated `datasets/yolo-knife/`; source CCTV `datasets/external/cctv-knife/`; Open Images annotations `datasets/external/open-images/open-images/`.
- Hard negatives: Open Images images containing phone, bottle, scissors, fork, or spoon and no knife bbox. Explicit verified-negative status is preserved per row in `split_manifest.json`. All 340 were screened by the OIV7 pretrained model at confidence 0.03. Two were flagged and visually reviewed; both are valid confusers, not missed knife annotations. Report: `reports/knife-hard-negative-review.json` and contact sheet `.jpg`.
- Base model: `training/models/yolov8n-oiv7.pt`, Ultralytics YOLOv8n pretrained on Open Images V7 (601 classes); its Knife weight row was automatically remapped into the one-class head.
- Exact active command (unchanged, still the one running as PID 16668):
  `python -m training.train --dataset training/knife-dataset.yaml --config training/configs/knife-cpu.yaml --run`
- Config confirmed from `training/configs/knife-cpu.yaml`: 30 epochs, patience 8, imgsz 512, batch 8, CPU, freeze 10, seed 20260828, deterministic, AdamW auto, mosaic 0.25, no mixup, fliplr 0.5/flipud 0.0.
- Run directory confirmed: `runs/detect/training/runs/knife-v1/`.
- Resume command (only if training is interrupted before completion; NOT needed right now since PID 16668 is still alive and progressing):
  `python -c "from ultralytics import YOLO; YOLO(r'runs/detect/training/runs/knife-v1/weights/last.pt').train(resume=True)"`
- Files created/changed by Codex, re-confirmed present via `git status --porcelain` this session: `.gitignore` (modified), `training/train.py` (modified), plus untracked `HANDOFF_TRAINING.md`, `reports/knife-hard-negative-review.jpg`, `reports/knife-hard-negative-review.json`, `runs/`, `training/configs/knife-cpu.yaml`, `training/knife-dataset.yaml`, `training/prepare_knife_dataset.py`, `training/review_knife_negatives.py`. None of these were modified by Hermes in this takeover session except this file, `HANDOFF_TRAINING.md`.
- Remaining, unchanged from Codex's plan: wait for training to actually finish/early-stop, evaluate `best.pt` on the untouched 162-image test split, calibrate threshold, export fixed-shape ONNX, repair/verify Python ONNX Runtime (blocked on missing Microsoft Visual C++ Redistributable per Codex's note — not yet re-verified by Hermes), integrate knife-only class mapping into the app, update manifest/assets, run web tests/lint/build, run image/video end-to-end inference. Real target-camera footage is still absent, so deployment accuracy must remain qualified.

Last updated: 2026-08-28 15:40 Asia/Bangkok (Hermes takeover)

## Current objective

Train and deploy **knife detection only**. Do not train gun/firearm classes. The production goal is to detect a real knife near/associated with a person and feed the existing multi-frame danger-confirmation path. Do not claim camera accuracy until an independent test set and real target-camera clips have been evaluated.

## Five-step plan and current step

1. **Completed** — Audit the existing pipeline, hardware, and available knife data.
2. **In progress** — Collect and materialize a larger knife dataset plus hard negatives, with leakage-safe train/val/test splits.
3. Pending — Fine-tune the knife detector and select a checkpoint from validation metrics.
4. Pending — Evaluate on the untouched test split and calibrate the production threshold.
5. Pending — Export ONNX, integrate into the web app, and verify end-to-end inference/build/tests.

## Work completed

- Audited the production call path. Only `public/models/coco/model.onnx` exists. `public/models/weapon/model.onnx` and all 117 declared external tensors are missing, so current knife alerts are a dead path.
- Verified the shared COCO model is used only for person class 0 and phone class 67; its COCO knife class is not passed into the danger path.
- Ran `node --experimental-strip-types --test app/vision.test.ts`: 15/15 passed. These tests use synthetic `Detection` objects and do not prove visual knife recognition.
- Ran `python -m unittest tests.test_production_benchmark`: 6/6 passed. This validates benchmark code only.
- Audited hardware: Intel Core i5-1235U (10 cores/12 logical), about 15.6 GB RAM, no NVIDIA/CUDA, about 301.7 GB free on C:. Training must be CPU-oriented.
- Inspected existing Open Images V7 test-split metadata: 842 unique images / 1,158 total bbox rows across phone, gun, and knife. Knife currently contributes **216 bbox rows**. Image bytes have not yet been downloaded.
- User then narrowed the scope to knife only and explicitly requested more knife data and careful training.

## Work currently running

- Python dependencies are being installed with:

  `python -m pip install --upgrade ultralytics onnx onnxruntime`

- Current installer process at the time of this update: PID **2468**, started 2026-08-28 14:24:01 local time. It is downloading/installing the Windows CPU PyTorch stack. This is dependency installation, not model training.
- No training process has started. Current epoch: N/A. Current training metrics: N/A.

## Dataset sources and paths

- Current annotations source: Open Images V7 official bounding-box annotations, test split, ingested by `training/ingest_open_images_objects.py`.
- Current metadata file: `datasets/metadata/open-images.objects.jsonl`.
- Source annotation CSVs: `datasets/external/open-images/open-images/oidv7-class-descriptions.csv` and `datasets/external/open-images/open-images/test-annotations-bbox.csv`.
- Intended image URL pattern currently recorded in metadata: `https://s3.amazonaws.com/open-images-dataset/test/<IMAGE_ID>.jpg`.
- Image bytes: not downloaded yet.
- Final YOLO dataset target path: `datasets/yolo-knife/` (not created yet).
- Existing target-camera dataset directories are empty except `.gitkeep`: `datasets/camera-real/raw/holding_weapon/` and `datasets/camera-real/reviewed/holding_weapon/`.

## Current counts

- Existing Open Images metadata: 842 unique images total.
- Existing knife annotations: **216 knife bbox rows**. A unique knife-image count still needs to be computed during materialization.
- Existing gun annotations: 462 rows, but these must be excluded per the user's updated scope.
- Existing phone annotations: 480 rows; these may be used only as hard-negative context, not as a trained positive class.

## Planned hard negatives

Hard-negative materialization has not started. Use images containing common knife confusers, preferably with no knife annotation: cell phones, bottles, scissors, forks/spoons, rulers/pens/tools where licensed data is available. Include background/empty label files for negative images. Keep negative source/image IDs leakage-safe across splits. Target-camera negatives are currently unavailable and remain a required final validation source.

## Planned split structure

Not created yet. Intended structure:

```text
datasets/yolo-knife/
  images/{train,val,test}/
  labels/{train,val,test}/
  dataset.yaml
  split_manifest.json
```

Split whole `image_id` groups, never individual bbox rows. A deterministic approximately 70/15/15 train/val/test allocation is planned. The test split must remain untouched during training and threshold selection. Exact counts must be written here after materialization.

## Model and training configuration

- Intended base model: Ultralytics YOLO nano detector pretrained on COCO (exact checkpoint/version not downloaded or finalized yet; likely `yolo11n.pt` if supported by installed Ultralytics 8.4.131).
- Intended task: object detection with one positive class, `knife`.
- Device: CPU.
- Input size: likely 640, subject to measured CPU feasibility.
- Epochs/batch/augmentations: not finalized. Use deterministic seed, conservative geometry augmentation, early stopping, and no vertical flip. Record exact final config before starting.
- Exact training command: not available yet because dataset/config/base checkpoint do not yet exist. Do not invent or run a command until validation reports READY.

## Packages

Installation was in progress when this file was written. Requested packages:

- `ultralytics` (resolver selected 8.4.131)
- `torch` (resolver selected 2.13.0 Windows CPU build)
- `torchvision` (resolver selected 0.28.0)
- `onnx` (resolver selected 1.22.0)
- `onnxruntime` (resolver selected 1.29.0)
- Transitive dependencies include OpenCV, Pillow, PyYAML, matplotlib, polars, and others.

After installer completion, verify actual versions with:

`python -c "import torch, ultralytics, onnx, onnxruntime; print(torch.__version__, torch.cuda.is_available(), ultralytics.__version__, onnx.__version__, onnxruntime.__version__)"`

## Files created or modified in this session

- Created `HANDOFF_TRAINING.md` only.
- No production code, dataset script, manifest, or model asset has been changed yet.

## Checkpoints and resume

- Training has not started.
- `last.pt`: does not exist.
- `best.pt`: does not exist.
- Resume command: not applicable yet. Once training starts, record the exact run directory and use Ultralytics resume against the actual `last.pt`, for example `yolo detect train resume model=<absolute-or-repo-relative-last.pt>` only after confirming that path exists.

## Remaining work

1. Finish dependency installation and verify imports/versions.
2. Find/download a substantially larger licensed knife bbox dataset, ideally Open Images train+validation+test Knife annotations, and retrieve image bytes.
3. Add/download hard negatives for frequent false-positive objects.
4. Write a reproducible downloader/materializer that checks HTTP/image validity, deduplicates image IDs, creates YOLO labels, and emits checksums/counts/split manifest.
5. Review data quality and remove corrupt/ambiguous samples; keep provenance.
6. Download/fix the exact base checkpoint locally and create a knife-only training config.
7. Run validation-only entry point, then train on CPU. Record PID, epochs, metrics, run directory, `last.pt`, and `best.pt` here.
8. Evaluate `best.pt` on untouched test data. Produce precision, recall, F1, mAP50, mAP50-95, confusion matrix, and threshold sweep. Add hard-negative false positives.
9. Export ONNX with a browser-compatible fixed input contract if needed; validate ONNX Runtime output shape and numerical sanity.
10. Update production manifest/runtime class mapping for the knife-only model. Remove dependence on missing 9-class external-data model. Preserve person association and multi-frame confirmation.
11. Run unit tests, lint/build, and an end-to-end local browser inference test on positive and negative images/video.
12. Collect real target-camera clips (knife positives and safe negatives) and benchmark them before calling the feature production-ready.

## Current errors, warnings, and risks

- **No GPU:** training will be slow on CPU; use nano model and practical batch size/workers.
- **Only 216 knife bbox rows currently available:** insufficient for a robust deployment claim; dataset expansion is mandatory.
- **No real camera knife footage:** domain shift from stock/Open Images imagery to the installed camera is unmeasured.
- **No reviewed hard-negative set yet:** elongated objects may create false alarms.
- **Open Images rows are currently marked unreviewed:** do not silently claim manual review.
- **Holding behavior is not directly labeled:** a knife detector plus person-box proximity can infer “knife near/held by person,” but it is not hand-keypoint recognition. UI wording and evaluation must reflect this distinction.
- **Current app expects a 9-class weapon model:** a knife-only model requires an explicit class-mapping/runtime change; do not drop it in under the old manifest without adapting class IDs.
- **Current production benchmark says `NOT BENCHMARKED`:** do not overwrite this status until real predictions and ground truth exist.
- The repository was clean before this handoff file was added. Preserve unrelated user files and changes.

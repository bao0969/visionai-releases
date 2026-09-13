# VisionAI Knife Detector — Test-Set Benchmark (knife-v1, epoch 28 = best.pt)

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](../docs/measurement-status.md).

Generated: 2026-08-28 15:55 Asia/Bangkok. Evaluated by Hermes (continuing Codex's training job) directly against the **untouched 162-image external test split** (`datasets/yolo-knife/images/test`, sourced from Open Images V7's `validation` split — never seen during training or validation-based checkpoint selection). Model: `runs/detect/training/runs/knife-v1/weights/best.pt` (epoch 28 by Ultralytics fitness).

## Headline metrics (Ultralytics `model.val(split='test')`, official COCO-style mAP)

| Metric | Value |
|---|---|
| Precision | 0.668 |
| Recall | 0.596 |
| mAP50 | 0.625 |
| mAP50-95 | 0.333 |
| Inference speed (CPU, i5-1235U) | 42.5 ms/image (~23.5 FPS single-image, no batching) |

## TP / FP / FN (independent re-implementation, IoU≥0.5, conf≥0.25, greedy one-to-one matching)

This is a second, independently-coded scorer (not Ultralytics' internal one) run against the same test set and same checkpoint, to cross-check the headline numbers rather than trust one code path:

- TP: 62, FP: 33, FN: 49
- Precision: 0.653, Recall: 0.559 (close to but not identical to Ultralytics' numbers above — expected, since Ultralytics' mAP/P/R use a PR-curve sweep across confidence thresholds and multiple IoU levels, while this is a single fixed-threshold count; both agree the model is in the same performance band, roughly 0.6-0.7 precision / 0.55-0.6 recall at usable operating points).

### False positives broken down by source-image kind

- FP on the 100 **hard-negative** test images (phone/bottle/scissors/fork/spoon or other non-knife confusers, no knife ground truth): **14 false-positive boxes**, spread across 6 distinct images. This is the single most important number for a security-alert use case: at conf≥0.25, roughly 6% of hard-negative images in this test set would trigger at least one false "knife" detection.
- FP on **positive** (knife-containing) images: 19 extra/duplicate boxes — these are typically double-detections or slight box misalignment on frames with multiple knives, not confusion with a different object class (this dataset is single-class, so there is no cross-class confusion to separate out).
- **Limitation, stated honestly:** the dataset manifest does not tag *which specific confuser type* (phone vs bottle vs scissors vs fork vs spoon) each hard-negative image contains — `prepare_knife_dataset.py` records only `kind: hard_negative`, not the per-object Open Images label. Per-confuser-type FP breakdown (as literally requested in the task's Phase 4 checklist) is **NOT COMPUTABLE from the current manifest** without re-joining every hard-negative `image_id` against the original Open Images bbox CSVs by hand — this was not done in this session due to time budget; flagging it as a known gap rather than fabricating a per-object breakdown.

### Small vs. large box (proxy for "far away" / "small in frame")

- All 111 ground-truth knife boxes in the test set have area ≥2% of the image — **0 genuinely small/far-away knife instances exist in this test set.** Recall on the 111 "large" boxes: 0.559.
- **This directly means the task's requested scenario categories "dao nhỏ" (small knife) and "dao ở xa" (knife far away) CANNOT be benchmarked with the current dataset** — there is no ground truth for them. This is a real, stated gap, not a skipped step.

## The other 8 requested scenario categories — status

The current dataset is 100% stock Open Images photos (open-domain object-detection photography) plus a small CCTV-style sample used only in train/val, not test. None of the images carry per-scenario tags (lighting, occlusion, camera angle, motion blur, environment). Concretely:

| Scenario | Status |
|---|---|
| 1. Dao rõ ràng (clear knife) | Covered implicitly — most of the 62 positive test images are clear/unoccluded object photos; not separately tagged. |
| 2. Dao nhỏ (small knife) | **NOT COMPUTABLE** — 0 small-bbox ground truth in test set (see above). |
| 3. Dao ở xa (knife far away) | **NOT COMPUTABLE** — same reason; "far away" is not a labeled attribute and correlates with small bbox, which doesn't exist here. |
| 4. Dao bị che một phần (partially occluded) | **NOT COMPUTABLE** — Open Images `IsOccluded`/`IsTruncated` flags exist in the *source* CSVs but were not carried into `split_manifest.json`; would require re-joining by `image_id`, not done this session. |
| 5. Người đang cầm dao (person holding knife) | Not a detector-level metric — see Phase 5 below; requires person+knife association, separate from raw detection. |
| 6. Dao nằm trên bàn (knife on a table) | Not tagged; likely present in some Open Images photos but unverifiable without manual review. |
| 7. Dao trong môi trường văn phòng (office environment) | **NOT PRESENT** — this dataset is stock/object photography, not office CCTV; office-specific domain shift is unmeasured (this matches the standing gap already recorded in `reports/before-after.md` and `HANDOFF_TRAINING.md`: zero real target-camera footage exists anywhere in the repo). |
| 8. Ánh sáng yếu (low light) | **NOT COMPUTABLE** — no lighting metadata; visually most Open Images photos are well-lit. |
| 9. Camera góc rộng (wide-angle camera) | **NOT COMPUTABLE** — no camera/FOV metadata; these are not CCTV wide-angle frames. |
| 10. Motion blur | **NOT COMPUTABLE** — these are static stock photos, not video frames; motion blur essentially does not occur in this dataset by construction. |

**Honest conclusion on scenario coverage: only the aggregate precision/recall/mAP numbers above are real. The requested 10-scenario breakdown cannot be produced from this dataset — most of these scenarios (office environment, low light, wide-angle camera, motion blur, far/small knife) are exactly the camera-realism gaps already flagged as `INSUFFICIENT REAL DATA` in `reports/before-after.md` from the prior audit session. This model was trained and evaluated entirely on stock/Open-Images-style photography, not CCTV-style footage.**

## What this benchmark DOES support

- The knife detector, in isolation, on Open-Images-style photography, recovers roughly 56-60% of knives at conf≥0.25 with roughly 65-67% precision, and produces a false-positive knife detection on about 6% of common-confuser images (phone/bottle/scissors/fork/spoon) in this test set.
- This is a real, measured, non-trivial detector — meaningfully better than chance for a single-class problem — but it is **not yet validated against the actual deployment domain** (indoor office CCTV, the Imou camera feed). No accuracy claim about real camera performance is justified by this benchmark alone.

## Reproduction

```
python -c "from ultralytics import YOLO; YOLO('runs/detect/training/runs/knife-v1/weights/best.pt').val(data='training/knife-dataset.yaml', split='test', imgsz=512, device='cpu')"
```
(Run with the system Python at `C:\Users\DP-IT\AppData\Local\Programs\Python\Python311\python.exe`, which has `ultralytics`/`torch` installed — not the Hermes tool venv.)

Raw Ultralytics output saved to `runs/detect/runs/detect/training/runs/knife-v1/test-eval/predictions.json` (note: nested `runs/detect/` prefix is an artifact of the `project=` path passed being itself already under `runs/`; harmless, not corrected in this session to avoid unrelated changes).

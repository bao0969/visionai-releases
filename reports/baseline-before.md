# VisionAI Behavior-Recognition Baseline (BEFORE)

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](../docs/measurement-status.md).

**Status:** NOT BENCHMARKED

## Reason

The current VisionAI production behavior pipeline (see `docs/ai-recognition-audit.md`)
is a heuristic/rule-based system operating on ONNX object-detection output and
single-frame posture heuristics -- it is not a trained classifier over the
taxonomy used in this dataset build (`standing`, `sitting`, `walking`, `running`,
`punching`, `fighting`, `hard-negatives`, ...), and it does not emit
per-sample confidence scores in a form that can be replayed against the
independent test set built in this session.

Per the task's evaluation contract (`training/benchmark.py`), a BEFORE
benchmark requires **real predictions from the currently-deployed pipeline**
on the same independent test samples used for the candidate. Those
predictions do not exist and were not fabricated to fill this report.

## What this means for BEFORE/AFTER comparison

- No numeric BEFORE precision/recall/F1/FPS is reported here.
- The AFTER numbers in `reports/candidate-temporal-lr-v2/model-evaluation.md`
  describe the **candidate temporal pose classifier only**, evaluated in
  isolation on a real, leakage-checked, subject-disjoint independent test
  split (2,013 samples, 4 classes: hard-negatives, punching, running,
  walking).
- Because there is no real BEFORE measurement, this session's AI-accuracy
  improvement claim is **NOT PROVEN** (per the task's Section 24 definition)
  and no production change or promotion is proposed.

## Path to a real BEFORE benchmark

To produce a genuine BEFORE number, the production pipeline needs to be run
(offline, read-only) over the same test-split video clips used here and its
raw detections logged in the `benchmark.py` JSONL schema (`sample_id`,
`session_key`, `split`, `ground_truth`, `predictions`, `conditions`). That
was out of scope for this dataset-construction pass and would require access
to/instrumentation of the live inference code path, which was not modified
here (Section 0 safety rule: additive only, no production pipeline changes).

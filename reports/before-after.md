# VisionAI — Before vs After (Golden Test)

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](../docs/measurement-status.md).

Status: **INSUFFICIENT REAL DATA** — cannot execute BEFORE vs AFTER on the golden test set this session, per stop-conditions in the task brief. This is a factual blocker, not a decision to avoid measuring.

## Why this stopped here (evidence)

1. **No real camera-real footage exists to build a golden test set.**
   `datasets/camera-real/raw/**` and `datasets/camera-real/reviewed/**` are empty scaffolding (only `.gitkeep` placeholders, verified this session with `find datasets/camera-real -type f`). A repo-wide search for `*.mp4/*.avi/*.mkv/*.mov` outside `.git`, `node_modules`, and the already-catalogued `datasets/external` KTH archive returned **zero results**. KTH lab footage (599 videos) is explicitly disqualified for a golden test set by this task's own rule: "Không copy sequence từ KTH train/test hiện tại" and "Ưu tiên video giống CCTV/camera văn phòng" — KTH is 1990s single-subject lab footage on a plain background, not CCTV-like.
2. **Stock/public "CCTV-style" footage (Pixabay/Mixkit/Coverr) was located via web search but was NOT downloaded or auto-labeled.** Per the task's explicit constraint — "Không được tự gắn nhãn camera-real nếu không chắc chắn" — labeling unfamiliar stock footage without a human reviewing each clip against the taxonomy would be exactly the kind of self-assigned, unverified ground truth this task forbids. This is a `cần đăng nhập/review bên thứ ba`-class stop condition (human review required) named explicitly in the constraints as a reason to pause and ask, not fabricate.
3. **Production's actual inference runtime (`onnxruntime-web`) only runs inside a browser** (canvas-based letterboxing, `getImageData`, WebGPU/WASM). This session's environment has neither `onnxruntime` (Python) nor `onnxruntime-node` installed, and installing/porting the exact `app/vision.ts` + `app/page.tsx` detection→heuristic→alert cascade to a headless runtime bit-for-bit is itself a multi-day engineering task that was not attempted, to avoid the exact anti-pattern the brief warns against: building more infrastructure before proving it's needed. A browser-driven benchmark (driving the real page with real video files) is the correct next step once real golden video exists — see "Next steps" below.

## What WAS built this session (real, tested, evidence below)

- `reports/current-production-pipeline.md` — full audit of the actual production camera→alert pipeline, stage by stage, re-confirming and extending `docs/ai-recognition-audit.md`. Confirms: production is a single shared COCO detector + hand-written heuristics, NOT a trained behavior classifier; `weapon`/`phoneFallback` model binaries are absent from disk (`ls public/models/weapon` / `ls public/models/phoneFallback` → "No such file or directory", re-checked this session) so fighting/holding_weapon/punching/slapping alerts are dead code in the deployed app; posture is a bbox-aspect-ratio heuristic with no keypoints; phone-use is geometry-only (the richer `scorePhoneUse` fusion in `lib/ai/behavior-engine.ts` is explicitly shadow-only per its own docstring and is never called from the alert path).
- `training/production_benchmark_metrics.py` — real, tested benchmark scoring module built test-first (see `tests/test_production_benchmark.py`, 6 tests, RED confirmed via `ModuleNotFoundError` before the module existed, then GREEN — `python -m unittest tests.test_production_benchmark -v` → 6/6 ok). It:
  - Refuses to load any golden annotation unless `reviewed: true` (raises `ValueError` otherwise — verified by test).
  - Refuses annotations pointing at video files that don't exist or are empty on disk when `require_video_bytes=True` (verified by test).
  - Computes confusion matrix, per-class precision/recall/F1, false-alarm count, and **False Alarms/Hour** from real negative-footage duration (verified with a synthetic PASS/FAIL fixture matching the spec's own example: 1 false alarm over 0.5 negative-hours → 2.0 FA/hour, matches expectation exactly).
  - Matches predicted events to ground truth by **video + time overlap**, not just video name (verified: a same-video, non-overlapping prediction correctly counts as both a false positive and a false negative, not a true positive).
  - Returns `{"status": "INSUFFICIENT REAL DATA", ...}` instead of fabricating a score when given empty ground truth (verified by test).
  - Full suite regression check: `python -m unittest discover -s tests -p "test_*.py"` → **26/26 tests pass**, no regressions to the existing `test_benchmark.py`, `test_prepare_dataset.py`, `test_training_entrypoints.py`.

## What this proves and does not prove

- Proves: the scoring math is correct and honest (it cannot silently pass fake data — every guard is unit-tested).
- Does NOT prove: anything about VisionAI's real-world accuracy. No production run has been scored yet because there is no golden test set to score it against.

## Next steps to actually produce a BEFORE number (not done this session — needs user input)

1. **User must supply real reviewed camera footage** (from the Imou camera already deployed, or explicitly user-approved stock CCTV-style clips) — this is the credential/review-gate stop condition from the task brief, not something to bypass.
2. Once footage exists: write `datasets/golden-test/annotations.jsonl` (schema already defined and validated by `load_golden_annotations`) with a human reviewing and time-stamping each clip.
3. Drive the actual production page (`app/page.tsx`) with a headless browser (Playwright) feeding the golden clips as a fake camera source, capture the real `saveAlert()` calls it emits, and run those through `evaluate_events()` in this module — this measures the true end-to-end system, not a proxy.
4. Only after that BEFORE number exists does an AFTER/candidate comparison become meaningful.

## Decision

**PROMOTION DECISION: INSUFFICIENT REAL-WORLD DATA.** No production change was made. No candidate was promoted. No metric was fabricated.

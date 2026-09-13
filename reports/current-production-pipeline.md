> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](../docs/measurement-status.md).


# VisionAI — Current Production Pipeline (Audit)

Generated: 2026-08-28. Production code path unchanged since commit `a38c57e` (verified: `git log` shows the only commit after it, `dc27fb8`, touches only `training/`, `datasets/`, `reports/`, `.gitignore` — zero production files). This document is a fresh verification pass on top of the existing `docs/ai-recognition-audit.md` (2026-08-27, same HEAD lineage), re-confirming its claims still hold and adding the pipeline-stage table this task requires.

## 0. TL;DR

Production is **NOT a trained classifier**. It is a single generic COCO object detector (person + cell phone classes only) plus hand-written heuristic rules (bbox aspect ratio for posture, bbox geometry for phone-in-hand, a local IoU tracker for one feature only). There is no accuracy benchmark for this pipeline anywhere in the repo. `weapon` and `phoneFallback` models are wired in code but their `.onnx` binaries do not exist on disk or in git history — that code path is dead in the current build.

## 1. Pipeline stages (file / function / input / output / threshold / model / weakness)

| Stage | File:Lines | Input | Output | Threshold | Model | Known weakness |
|---|---|---|---|---|---|---|
| Camera input | `app/api/imou/live/route.ts`, `app/api/imou/media/route.ts`, `lib/imou.ts` | Imou Cloud OpenAPI creds | HLS proxy stream (browser) | n/a | n/a | No decoded-FPS/dropped-frame telemetry |
| RTSP direct (desktop) | `electron/` (ffmpeg wrapper) | RTSP URL | fMP4 pipe → MediaSource | n/a | n/a | Not benchmarked on real Imou camera |
| Model/session load | `app/vision.ts:54-146` | `/models/manifest.json` | ORT `InferenceSession` (WebGPU→WASM fallback) | n/a | see §2 | `weapon`/`phoneFallback` binaries absent — session creation for those silently fails, feature is a no-op |
| Preprocess | `app/vision.ts:330-380` | video frame | letterboxed 640×640 (or manifest size) float32 CHW tensor, /255 normalize | n/a | n/a | No per-camera lens/exposure profile, no mean/std norm |
| Detection (person, phone) | `app/vision.ts:346-421` (`runModel`) | tensor | `Detection[]` (bbox, score, classId, label) | phone 0.22, posture/person 0.30 (runtime override, both point at the same COCO binary) | `public/models/coco/model.onnx`, 12,851,049 bytes, YOLO-style `[1,84,8400]` output, 80 COCO classes | Single general-purpose COCO model reused for two logically different tasks (phone-detection, person-for-posture); not a phone/weapon-specific model despite manifest naming |
| Detection (weapon/danger) | `app/vision.ts:1124-1143` (`page.tsx`), thresholds `app/vision.ts:32-45` | tensor | `Detection[]` per class (mask/gun/pistol/knife/punch/slap/violence/holding-weapon) | per-class 0.65–0.82 | `public/models/weapon/model.onnx` — **file does not exist**; `manifest.weapon` session never loads | Entire weapon detection path is present in code but **not deployable from this repository** — confirmed absent again in this audit pass (`ls public/models/weapon` → No such file or directory) |
| Person NMS/dedup | `app/vision.ts:194-201` (`deduplicatePeople`) | posture `Detection[]` | deduped `Detection[]` | IoU 0.55 | n/a (geometry only) | Class-agnostic NMS only; no re-ID |
| Posture heuristic | `app/vision.ts:214-240` (`inferCoarsePosture`) | person bbox | `sitting`/`standing` label | height/width ≥ 2.3 → standing; bbox width <6% of frame → sitting | n/a — **no pose/keypoint model**, pure bbox-ratio heuristic | Cannot represent bending/squatting/lying/sit-down/stand-up transitions; single global ratio threshold tuned from 2 user bug reports, not a validation sweep |
| Person tracking | `lib/ai/person-tracker.ts` | frame-to-frame boxes | `trackId` per box | IoU 0.25, TTL 2000ms | n/a (greedy IoU, explicitly documented as "not ByteTrack") | Only used by the intrusion-zone feature (`app/spatial-events.ts`); posture/phone/weapon/behavior state is **not** per-track — it's global scene state (`temporalRef.current`), so multiple people mixing in frame can corrupt each other's confirmation timers |
| Phone-holding association | `app/vision.ts:446-496` | phone + person `Detection[]` | `sitting`/`standing`/`unknown` held flags | geometric center/overlap scoring, no learned weights | n/a | No wrist-keypoint proximity, no gaze/attention signal despite `lib/ai/behavior-engine.ts` defining `PhoneUseSignals.wristProximity`/`headAttention` — that richer scorer (`scorePhoneUse`) exists but is explicitly documented as **shadow-only, never called from the production alert path** (see file docstring) |
| Behavior fusion / alert decision | `app/page.tsx:1145-1306` | people, phones, dangerous detections, Wi-Fi CSI motion fusion, intrusion tracker | headline/level (`safe`/`warning`/`danger`) + `saveAlert()` call | temporal confirmation 500–1800ms depending on class; sitting-phone 1500ms; crowd ≥4 people for 4000ms; incident-reminder cooldown 60000ms | n/a — hand-written if/else rule cascade | No learned fusion, no calibrated confidence, no confusion-matrix-validated thresholds; "fighting"/"punching"/"slapping" classes only exist behind the absent weapon model |
| Evidence capture | `app/page.tsx:461-563` | canvas + drawn boxes | JPEG ≤480px, quality 0.72, localStorage (≤50 alerts, ≤12 images) | n/a | n/a | No raw unannotated frame, no clip, no model-version stamp saved with evidence |
| Alert persistence | `app/api/video-events/ingest/route.ts`, SQLite (`data/video-events.db`) | alert record | stored event, searchable | n/a | n/a | `confidence` field hardcoded to `0` on ingest (see audit §7.2) |
| Alert notification | `app/api/alerts/notify/route.ts`, `lib/notify.ts` | danger-level alert | Telegram message | rate-limited 20/min per process | n/a | Requires `TELEGRAM_BOT_TOKEN`/`TELEGRAM_CHAT_ID` env vars (per user's own setup, not yet configured per session memory) |

## 2. Model inventory (re-verified this session)

| Asset | On disk? | Size | Notes |
|---|---|---|---|
| `public/models/coco/model.onnx` | YES | 12,851,049 bytes | Only real model binary in the repo |
| `public/models/manifest.json` | YES | 22,966 bytes | Declares 4 logical models; runtime overrides `phone`/`posture` to point at COCO |
| `public/models/phone/model.onnx` | NO | — | Declared in manifest, never resolved (overridden to COCO before use) |
| `public/models/posture/model.onnx` | NO | — | Same as above |
| `public/models/phoneFallback/model.onnx` + 117 external tensors | NO | — | Confirmed absent again: `ls public/models/phoneFallback` → No such file or directory |
| `public/models/weapon/model.onnx` + 117 external tensors | NO | — | Confirmed absent again: `ls public/models/weapon` → No such file or directory |

## 3. What "behavior classes" actually exist in production today

Cross-referencing the taxonomy against the actual alert-producing code in `app/page.tsx`:

| Taxonomy class | Production status |
|---|---|
| standing / sitting | Heuristic bbox-ratio only, **not a trained classifier**, no benchmark |
| sitting_down / standing_up | **Not implemented** — no transition detection anywhere in `app/` |
| walking / running | **Not implemented** — no motion/gait classifier in production |
| bending | Listed as a `PostureState` type in `lib/ai/temporal-state.ts` but **no code path ever assigns it** — always `unknown`/`standing`/`sitting` from the heuristic |
| using_phone / calling_phone | `classifyPhoneUse` (geometry only) drives the one real alert (`sitting-phone`, warning level). The more rigorous `scorePhoneUse` in `lib/ai/behavior-engine.ts` is explicitly shadow-only and not wired to `saveAlert()` |
| punching / slapping / fighting / holding_weapon | Defined as weapon-model class IDs (`app/vision.ts:32-45`, `spatialEvidenceClass`) but the weapon model binary is absent — **dead code path, not deployable** |
| normal / hard-negatives | No explicit "normal" class or hard-negative suppression logic; absence of any alert is the implicit "normal" state |
| crowd (≥4 people 4s) | Implemented, real, geometry+count only |
| intrusion zone | Implemented, real, uses the one actual tracker in the codebase |

## 4. Baseline metrics status (unchanged from 2026-08-27 audit, re-confirmed)

person/phone/posture/weapon/behavior precision, recall, F1, mAP: **NOT MEASURED**. False alarms/hour: **NOT MEASURED**. Decoded FPS / dropped frames / p50 / p95 latency for the full camera→alert pipeline: **NOT MEASURED**. The only timing number in the repo is a single synthetic-tensor CPU/WASM warmup (~212ms) on the audit machine, not a video-pipeline benchmark.

## 5. Conclusion for this task

There is currently **no accuracy number to beat**. "Production" is a rule-based system with one shared general-purpose object detector, not a trained classifier over the VisionAI taxonomy. A meaningful BEFORE benchmark therefore has to score this system's **end-to-end alert output** (label emitted by `saveAlert()`, or its `safe`/`warning`/`danger` `level`) against ground truth on real footage — not compare it to an offline pose-classifier F1, which is a different measurement space entirely. See `reports/before-after.md` for how this was executed and what the result was.

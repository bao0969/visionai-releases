# BEHAVIOR ACCURACY AUDIT

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](../docs/measurement-status.md).

Date: 2026-09-04. Repo: `du-an`. HEAD: `d4cca6a` (main). Method: re-verified the
prior 2026-08-28 static audits (`reports/security-behavior-callpath-audit.md`,
`reports/current-production-pipeline.md`, `reports/knife-model-benchmark.md`,
`reports/before-after.md`, `reports/baseline-before.md`,
`reports/candidate-temporal-lr-v2/model-evaluation.md`) against the current
source tree instead of re-deriving from scratch (their file/line evidence
still matches; only new commit since then affecting this area is `14e2b22`,
which added the standalone knife detector — confirmed present and wired).
No production code touched this pass.

## Behaviors found (11)

| # | Behavior | Current method | Models involved | Temporal? | Rule/threshold? | Confidence source | Likely failure modes | Category |
|---|---|---|---|---|---|---|---|---|
| 1 | standing / sitting (posture) | `inferCoarsePosture()` app/vision.ts:214 — bbox height/width ratio ≥2.3 = standing | Shared COCO detector (person class only) | No (per-frame; `lib/ai/temporal-state.ts` per-track voting exists but is **never called** from app/page.tsx) | Yes, single global ratio threshold, tuned from 2 bug reports not a sweep | COCO detection score only, not a posture confidence | Occlusion, bending/squatting/lying (no class for these), angled cameras, wide-angle distortion | B |
| 2 | using_phone (sitting/standing + holding) | `classifyPhoneUse()` app/vision.ts:486, geometry-only person↔phone box association | Shared COCO detector | Partial (1500ms hold-duration gate in page.tsx, no per-person track) | Yes, geometric center/overlap scoring, no learned weights | COCO phone-class score (thr 0.22) | Multi-person scenes mis-associate phone to wrong person (temporalRef is global scene state, not per-track); richer `scorePhoneUse()` (lib/ai/behavior-engine.ts) with wrist/attention signals exists but is explicitly shadow-only, never called | B |
| 3 | phone_detected (close-up fallback) | `selectClosePhoneFallback()` app/vision.ts:423 | `phoneFallback` model declared in manifest | No | Yes, aspect/area/height-ratio heuristic | N/A | **Model binary absent on disk** (`public/models/phoneFallback/` does not exist) — dead code, confirmed again this pass | D |
| 4 | fighting | `filterDangerousDetections` + `dangerous` array, classId 7 | `weapon` model (9-class YOLO) | Yes (temporal confirm 850-1200ms, Wi-Fi/visual motion gate) | Yes, per-class threshold 0.65 | Would be weapon-model score | **Model binary absent on disk** (`public/models/weapon/` does not exist) — `ensureModel('weapon',...)` 404s, caught silently, `sessionsRef.current.weapon` never set — confirmed again this pass (`ls public/models/weapon` → no such file) | D |
| 5 | holding_weapon | same pipeline, classId 8 | `weapon` model | Yes | Yes, thr 0.80 + phone-conflict suppression rule | N/A | Same missing-binary root cause as #4 | D |
| 6 | punching | same pipeline, classId 5 | `weapon` model | Yes | Yes, thr 0.70 | N/A | Same missing-binary root cause; separate offline `temporal_lr_v2` pose classifier exists (see #10) but is not wired to this path or any path | D |
| 7 | slapping | same pipeline, classId 6 | `weapon` model | Yes | Yes, thr 0.65 | N/A | Same missing-binary root cause as #4 | D |
| 8 | knife (in-frame) / person-holding-knife | `filterKnifeDetections()` + `personsHoldingKnife()` app/vision.ts:579,599 — standalone detector, added 14e2b22 | `knife` model (`public/models/knife/model.onnx`, 12.2MB, **confirmed present on disk**) | Yes (1200ms hold-confirm, `KNIFE_HOLD_CONFIRM_MS`) | Yes, conf thr 0.45 (tuned from precision/recall sweep on test set, not on production data) | Real YOLO detector confidence | Trained 100% on stock Open-Images photography, **zero real CCTV/office footage in train/val/test**; person-holding association is bbox-overlap geometry only (no hand keypoints) | **A** for "knife visible" (real trained detector) / **B** for "person holding knife" (AI detection + geometric rule) |
| 9 | crowd (≥4 people, 4s) | `page.tsx:1276-1281`, count threshold | Shared COCO detector (person count) | Yes, 4000ms confirm | Yes, `CROWD_PERSON_THRESHOLD=4` | COCO person-count | Occlusion undercounts a real crowd; wide FOV cameras may need a different threshold; no benchmark | C |
| 10 | intrusion zone | `updateIntrusionTracks()` app/spatial-events.ts:318 | Shared COCO detector (person) + local greedy IoU tracker (`lib/ai/person-tracker.ts`, explicitly "not ByteTrack") | Yes, real per-track dwell-time state machine (`entryConfirmMs`/`firstSeenInsideConfirmMs`) | Yes, polygon point-in-region + IoU 0.15 | COCO person score | Track ID switches under occlusion/crossing paths (greedy IoU has no re-ID or motion model); footpoint-based (bottom-center of box), degrades on partial-body boxes | B |
| 11 | camera compromised (too-dark/overexposed/obstructed) | `analyzeFrameSample()` app/behavior.ts:32 | None (pure pixel stats) | Yes, 2500ms confirm | Yes, brightness/contrast/edge thresholds | N/A | Not a "behavior" per se but shares the alert pipeline; thresholds hand-picked, no validation set | C |

**Not implemented at all (no code path, listed for completeness since asked for "toàn bộ"):** sitting_down/standing_up transitions, walking/running, bending (type exists in `lib/ai/temporal-state.ts` but nothing ever assigns it), face-covering/mask (only a static UI label string, no detector — silently rides on the same absent `weapon` model as fighting/punching/slapping since "Che mặt" has no dedicated classId anywhere in `vision.ts`/`manifest.json`).

**Offline-only, zero production wiring (confirmed again this pass — `grep -rn "temporal_lr" app lib` → 0 matches):** `training/checkpoints/temporal_lr_v2.json`, a 4-class (hard-negatives/punching/running/walking) pose-sequence classifier with real benchmarked numbers (see Baseline below) but no caller anywhere in `app/` or `lib/`. `lib/ai/behavior-engine.ts scorePhoneUse()` and `lib/ai/temporal-state.ts` (per-track posture voting) are likewise real, tested, unit-covered code with **zero callers** in the production alert path — both explicitly documented in their own source as shadow/未-wired.

## AI-trained behaviors
Only 2 real trained models exist on disk and are actually loaded in production: the shared COCO detector (person + cell phone classes, generic, not VisionAI-specific) and the standalone knife detector (`knife-v1`, genuinely trained for this task, benchmarked P=0.668/R=0.596/mAP50=0.625 on a 162-image held-out stock-photo test set — see Baseline). Everything else labeled "AI" in the UI (fighting/holding_weapon/punching/slapping/phone_detected-fallback) depends on model binaries that do not exist on disk.

## Pose/rule behaviors
posture (bbox ratio), using_phone (bbox geometry), person-holding-knife (bbox geometry), intrusion-zone (bbox + tracker + polygon), crowd (count threshold).

## Pure heuristic behaviors
camera-quality/compromised (brightness/contrast/edge on raw pixels, no model at all).

## Broken/unknown
fighting, holding_weapon, punching, slapping, phone_detected-fallback — all DEAD CODE, deterministic 404 on model fetch (missing `.onnx` binaries), not probabilistic. bending/sitting_down/standing_up/walking/running/face-covering — never implemented, no code path.

## Available evaluation data

- `datasets/yolo-knife/` — real, used, 162-image held-out test split (Open-Images-style stock photography). This is the ONLY behavior with an on-disk labeled test set actually scored against the actual deployed model.
- `training/` pose/temporal dataset (KTH lab footage + a 2013-sample independent split) — used to benchmark the **offline, unwired** `temporal_lr_v2` classifier only. Not representative of the production pipeline since production has no pose extraction at all.
- `datasets/camera-real/**` — **empty scaffolding only** (`.gitkeep` placeholders), confirmed again this pass via directory listing. Zero real camera/CCTV footage exists anywhere in the repo or its history.
- No dataset/labels/fixtures exist for: posture heuristic, phone-use geometry, crowd counting, intrusion-zone tracking, or camera-quality heuristic. These have never been scored against ground truth.

## Baseline metrics

| Behavior | TP | FP | FN | Precision | Recall | F1 | Notes |
|---|---:|---:|---:|---:|---:|---:|---|
| knife detector (in-frame, stock photos) | 62 | 33 | 49 | 0.653 | 0.559 | 0.602 | independent re-scorer, IoU≥0.5, conf≥0.25; Ultralytics' own val: P=0.668/R=0.596/mAP50=0.625. 14/100 hard-negative images (phone/bottle/scissors/fork/spoon) produced a false "knife" at conf≥0.25 (~6% FP rate on confusers). |
| person-holding-knife | — | — | — | DATA_GAP | DATA_GAP | DATA_GAP | No ground truth exists for the association step; only the raw detector was scored. |
| fighting / holding_weapon / punching / slapping | — | — | — | DATA_GAP | DATA_GAP | DATA_GAP | Cannot be measured: the model these depend on is not deployable, so there is no live output to score, and no golden real-camera test set exists to score it against even hypothetically. |
| posture (standing/sitting) | — | — | — | DATA_GAP | DATA_GAP | DATA_GAP | No labeled validation set anywhere in the repo. |
| using_phone | — | — | — | DATA_GAP | DATA_GAP | DATA_GAP | No labeled validation set. |
| crowd, intrusion-zone, camera-quality | — | — | — | DATA_GAP | DATA_GAP | DATA_GAP | No labeled validation set. |
| `temporal_lr_v2` (offline, NOT production) | — | — | — | see below | see below | see below | For reference only — this model is not reachable from any production code path. At the reported-optimal threshold band (~0.4-0.5): hard-negatives F1≈0.997, punching F1≈0.78-0.81, running F1≈0.84-0.87, walking F1≈0.70-0.72 (full sweep in `reports/candidate-temporal-lr-v2/model-evaluation.md`). This does NOT represent current production accuracy for any behavior. |

Confusion matrix: not applicable at the aggregate level shown above (single-class knife detector); a full multiclass confusion matrix exists only for the offline `temporal_lr_v2` candidate (`reports/candidate-temporal-lr-v2/model-evaluation.json`, not production-relevant).

Angle/distance/occlusion/low-light/motion-blur/multi-person/overlap/transition-state/ambiguous-action breakdowns: **DATA_GAP for every behavior** — the knife benchmark dataset is 100% static stock photography (0 small/far knife instances, no lighting/angle/occlusion tags carried into the manifest — see `reports/knife-model-benchmark.md` for the itemized per-scenario gap list), and no other behavior has any evaluation data at all.

## Ranking, weakest to strongest (evidence-based, not vibes)

1. **fighting / holding_weapon / punching / slapping** (tied last) — 0% functional in production; not a low-accuracy problem, a zero-output problem (missing binary).
2. **phone_detected close-up fallback** — same class of failure (missing `phoneFallback` binary), functionally absent, but its base case (in-hand phone via COCO) still works.
3. **posture (standing/sitting) and using_phone geometry** — functional but unmeasured; known structural weaknesses already documented in source comments (occlusion misreads "sitting" as "standing" in some geometries; global scene state, not per-track, so multi-person mixing can corrupt confirmation timers).
4. **person-holding-knife** — functional, unmeasured; weaker link than the underlying knife detector because it adds an unvalidated geometric association rule on top.
5. **knife (in-frame) detector** — the only behavior with a real number: P=0.65-0.67, R=0.56-0.60 on stock photos, and this is measured on a domain (Open Images stock photography) that is NOT the deployment domain (indoor office CCTV / Imou feed) — real-world accuracy is unverified in either direction.
6. **crowd, intrusion-zone, camera-quality** — functional, geometry/count-only, unmeasured but conceptually simple enough that structural risk is lower (no model dependency to go missing, no class-association ambiguity).

## Root cause per weak behavior

| Behavior | Root cause (from Phase 3 taxonomy) |
|---|---|
| fighting/holding_weapon/punching/slapping | **#12 Other** — not a training/tracking/data problem at all: the `.onnx` binary was simply never committed/deployed. This is a deployment/asset-pipeline gap, not a model-quality gap. Training more or tuning thresholds cannot fix a 404. |
| phone_detected fallback | Same as above — **#12 Other**, missing asset. |
| knife detector real-world gap | **#10 Domain mismatch (CCTV)** — trained/tested exclusively on stock object photography; zero office/CCTV footage in any split. Also **#7 insufficient training data** for the specific sub-cases (small/far/occluded/low-light knives — 0 such instances exist in the test set, so recall in those conditions is literally unknown, not just low). |
| posture heuristic occlusion misreads | **#6 Threshold/calibration** (single global ratio, no per-scenario tuning) combined with **#4 single-frame ambiguity** (no keypoints, cannot see what's occluding the lower body). |
| using_phone multi-person mixing | **#2 Tracking failure** (temporal confirmation state is global/scene-level, not attached to the IoU tracker that already exists in `lib/ai/person-tracker.ts` — the wiring exists elsewhere in the codebase but isn't used here). |
| person-holding-knife / dangerBelongsToPerson association | **#3 Pose/keypoint failure** (or rather, absence) — association is bbox-overlap only; no hand/wrist localization exists anywhere in the app. |

## Which behaviors actually need training

- **None, right now, for the top-priority fix.** The single biggest accuracy win available — recovering fighting/holding_weapon/punching/slapping — requires *deploying an existing asset spec*, not training a new model. Two sub-options exist and neither has been decided yet: (a) restore/build the `weapon` 9-class model referenced by `manifest.json` (unclear if it was ever trained — no checkpoint found in this repo), or (b) repurpose the already-trained offline `temporal_lr_v2` pose classifier (has real punching/running/walking/hard-negative numbers) by finally wiring the pose-extraction → sequence-buffer → classifier path into `app/`. Both are integration work first; only if wiring reveals the model itself under-performs on real footage would (re)training become necessary.
- **Knife detector** could benefit from domain-adaptation training (real CCTV footage) later, but that is blocked on real footage existing at all (Physical Gate — same blocker class as the RTSP milestone), not on repo work available today.
- **Posture/using_phone/crowd/intrusion** do not need training — they are calibration and wiring problems (per-track state, threshold tuning against real data once available), not model-capability problems, since no learned model is even in their loop today for posture/phone.

## Which can be fixed without training

1. Wire `lib/ai/temporal-state.ts`'s per-track posture voting into `app/page.tsx` (it already exists, is tested, and directly fixes the "global scene state corrupts multi-person confirmation" root cause for posture) — pure integration.
2. Wire the existing per-person IoU tracker (`lib/ai/person-tracker.ts`) into the phone-use confirmation path the same way it's already used for intrusion-zone — pure integration, fixes the using_phone multi-person mixing root cause.
3. Decide and resolve the `weapon` model asset gap (restore the missing binary, or formally retire the 9-class weapon manifest entry and its dead call path in favor of wiring `temporal_lr_v2`) — this is an architecture/model-contract decision (HIGH risk per project convention), not a code bug.
4. Add a golden test set (once real camera footage is available — physical/data blocker) to move posture/using_phone/crowd/intrusion from "unmeasured" to "measured," enabling real calibration instead of comment-documented guesses.

## Recommended implementation order

1. **[No training, LOW-MEDIUM risk, immediate]** Wire per-track temporal-state voting into posture (fixes root cause #6/#4 for posture, already-tested code, additive).
2. **[No training, LOW-MEDIUM risk, immediate]** Wire the existing IoU tracker into phone-use confirmation (fixes root cause #2 for using_phone, additive, reuses existing tested tracker).
3. **[Architecture decision needed from user — HIGH risk / escalation, per this project's own Hermes/OpenCode risk policy]** Resolve the weapon-model asset gap: either source/train/restore `weapon/model.onnx`, or formally wire `temporal_lr_v2` as its replacement for punching specifically (fighting/holding_weapon/slapping have no offline model at all yet, only punching does). This is the single highest-value fix (recovers 4 completely dead behaviors) but requires a real decision on model provenance/licensing before any code changes — not something to auto-decide from source alone.
4. **[Blocked on physical/data input]** Real-camera domain validation for the knife detector and a golden test set for posture/using_phone/crowd/intrusion — needs actual reviewed CCTV/office footage from the user, same class of blocker as the RTSP Physical Gate.

## Blockers hit in this pass

None yet for items 1-2 above (can proceed autonomously). Item 3 needs a user decision (model provenance is not something to infer/fabricate). Item 4 needs real footage (data/physical blocker, per policy: not fabricating footage or metrics).

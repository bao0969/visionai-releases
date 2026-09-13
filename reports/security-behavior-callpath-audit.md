# Security Behavior Production Audit

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](../docs/measurement-status.md).

Audit date: 2026-08-28. Repository: `C:/Users/DP-IT/Downloads/du-an`. HEAD: `7a11620` (verified `git log --oneline -1` at start of this audit). Scope: static code trace + on-disk asset verification. No production code modified (verified again at end: `git status --porcelain` shows only this new report file).

## Production Entry Point

FILE: `app/page.tsx`
FUNCTION: `startCamera()` (line 772) → calls `ensureModel('phone', ...)` (914) and `ensureModel('posture', ...)` (915) synchronously, then fires `void loadOptionalModels(preferWebGpu)` (931, **not awaited** — fire-and-forget) and `void inferenceLoop(video, generation)` (932).

## Frame Processing Call Path

```
startCamera()                              app/page.tsx:772
  -> ensureRuntime()                       app/page.tsx:615  (loads ORT + manifest.json)
  -> ensureModel('phone', ...)             app/page.tsx:914  (awaited, blocks camera start)
  -> ensureModel('posture', ...)           app/page.tsx:915  (awaited, blocks camera start)
  -> loadOptionalModels(preferWebGpu)      app/page.tsx:931  (NOT awaited, fire-and-forget)
       -> ensureModel('weapon', ...)       app/page.tsx:645,649
       -> ensureModel('phoneFallback',...) app/page.tsx:646,649
  -> inferenceLoop(video, generation)      app/page.tsx:932  (the per-frame loop)
       -> runModel(ort, phoneSession, ...)          app/vision.ts:346  (phone/COCO, every cycle)
       -> runModel(ort, postureSession, ...)        app/vision.ts:346  (person/COCO, alternating cycles)
       -> inferCoarsePosture(...)                   app/vision.ts:214
       -> deduplicatePeople(...)                    app/vision.ts:194
       -> runModel(ort, sessionsRef.current.weapon,...) app/page.tsx:1125  (ONLY if sessionsRef.current.weapon is set)
       -> filterDangerousDetections(...)            app/vision.ts:516
       -> confirmSpatialDetections(...)             app/vision.ts:256
       -> [decision block, see Alert Call Path]
```

## Alert Call Path

`saveAlert(label, alertLevel)` is defined at `app/page.tsx:508`. Every call site in the file (there are exactly 6, found via full-file search — no other file defines or calls a function with this name):

| Line | Call | Reachability |
|---|---|---|
| 1059 | `saveAlert('Cảnh báo camera bị che, quá tối hoặc lóa sáng', 'warning')` | LIVE — camera-quality path, no model dependency |
| 1179 | `saveAlert(\`Xâm nhập vùng giám sát...\`, 'warning')` | LIVE — intrusion-zone feature, uses only the person/posture COCO detection + IoU tracker |
| **1240** | `saveAlert(\`Nguy hiểm: ${label}\`, 'danger')` | **This is the only call site that can carry a weapon/danger-class label (fighting/holding_weapon/punching/slapping/etc.). See detailed trace below.** |
| 1267 | `saveAlert('Cảnh báo ngồi cầm điện thoại', 'warning')` | LIVE — phone-sitting heuristic, COCO-only |
| 1279 | `saveAlert(\`Cảnh báo đông người...\`, 'warning')` | LIVE — crowd count, COCO-only |

### Trace of line 1240's `label` variable back to its only data source

```
saveAlert(`Nguy hiểm: ${label}`, 'danger')                         app/page.tsx:1240
  label = [...new Set(dangerous.map(item => item.label))]...       app/page.tsx:1206
    dangerous = freshWeapons.filter(...)                           app/page.tsx:1160
      freshWeapons = freshSpatialDetections(cachedWeaponRef.current, ...)  app/page.tsx:1146
        cachedWeaponRef.current is set ONLY at app/page.tsx:1131, inside:
          if (shouldScanWeapon && sessionsRef.current.weapon) { ... }      app/page.tsx:1124
            shouldScanWeapon requires sessionsRef.current.weapon to be truthy  app/page.tsx:1122-1123
              sessionsRef.current.weapon is set ONLY inside ensureModel('weapon', ...)  app/page.tsx:633
                ensureModel('weapon', ...) is called ONLY from loadOptionalModels()      app/page.tsx:649
                  loadOptionalModels() calls createModelSession(ort, manifest.weapon, ...) app/vision.ts:97, via app/page.tsx:632
                    createModelSession fetches manifest.weapon.url = '/models/weapon/model.onnx'
                    ON DISK: public/models/weapon/model.onnx does NOT exist (verified this session, see Model Inventory)
                    => the fetch/session-create call throws (404 -> ORT load failure)
                    => caught by the try/catch in loadOptionalModels() (app/page.tsx:648-653)
                    => pushed to `failed` array, sessionsRef.current.weapon is NEVER assigned
```

**Conclusion of this trace: `sessionsRef.current.weapon` is undefined for the entire lifetime of every production camera session, unconditionally, because the file it needs does not exist on the server. Therefore `shouldScanWeapon` is always `false`, `cachedWeaponRef.current` never leaves its initial value of `[]` (set in `resetDetectionState()`, line 664), `dangerous` is always an empty array, and the danger-branch of `saveAlert` at line 1240 can never execute with a non-empty `label`. This is a deterministic, code-proven dead path — not a probabilistic or environment-dependent one.**

---

## fighting

**Status: DEAD CODE** (more precisely: DISCONNECTED at the model layer — the decision logic that would map to "fighting" doesn't even have a dedicated branch; see below).

Evidence:
- `A. Label declared where?` — Nowhere as a literal string "fighting" in `app/` or `lib/`. Only Vietnamese labels `Bạo lực` (classId 7, "violence") and `Đấm`/`Tát` exist in `public/models/manifest.json:weapon.classes` (verified via `python -c "json.load(...)"` this session).
- `B. Recognition logic location?` — `app/vision.ts:346` (`runModel`, generic YOLO decode) → `app/vision.ts:516` (`filterDangerousDetections`) → `app/page.tsx:1160` (`dangerous` filter) → `app/page.tsx:1216-1225` (per-class temporal-confirmation timers, classIds 5/6/7 get `wifiFusion.highMotion ? 850 : 1200`ms). There is no dedicated "fighting" function; `Bạo lực`/classId 7 is just one more class in the same generic weapon-class array.
- `C. Imported?` — Yes; `filterDangerousDetections`, `confirmSpatialDetections`, `dangerEvidenceKey`, `sameDangerEvidence` are all imported into `app/page.tsx` from `./vision.ts` (line 1-15 imports block) and used.
- `D. Called from production runtime?` — Yes, the JS functions are called every inference cycle (when `shouldScanWeapon` is true). But their *input* (`weaponRaw` from `runModel(..., sessionsRef.current.weapon, ...)`) can never be produced because `sessionsRef.current.weapon` is always undefined (see Alert Call Path trace). So the functions execute on an empty array forever.
- `E. Input source?` — Intended: ONNX weapon-model output. Actual: never invoked because the session never loads.
- `F. Model used?` — `public/models/weapon/model.onnx` (per `manifest.json`), an unnamed YOLO-style detector with 9 classes including `Bạo lực`.
- `G. Binary exists?` — **NO.** Verified this session: `find . -iname "*.onnx" -not -path "./work/*" -not -path "*/node_modules/*"` → only `./public/models/coco/model.onnx`. `public/models/weapon/` directory does not exist at all.
- `H. Fallback on load fail?` — Yes, but the fallback is "silently disable the feature," not another model: `loadOptionalModels()` (app/page.tsx:642-658) wraps each `ensureModel` call in try/catch, logs to `console.error`, and only updates a UI status string (`Model chính vẫn chạy · Chưa tải được: ...`). No alternate weapon/violence model is loaded.
- `I. Threshold?` — Yes, defined (`WEAPON_THRESHOLDS[6] = 0.65` for `Bạo lực`, `app/vision.ts:32-45`) but never evaluated against real data since the model never runs.
- `J. Temporal logic?` — Yes, real and correctly written (`requiredMs` computation at `app/page.tsx:1216-1225`, `confirmSpatialDetections`/`sameDangerEvidence` two-scan spatial confirmation) — but operates on permanently-empty input.
- `K. Can reach `saveAlert()`?` — Structurally yes (same `dangerous` array feeds line 1240), but never in practice because `dangerous` is always `[]`.
- `L. Feature flag disabling it?` — No explicit feature flag. The "flag" is de facto the missing binary file causing a permanent load failure. This is a **DISCONNECTED**, not **DISABLED-by-config**, state — no toggle exists to flip it on if the file were added; it would start working automatically if `public/models/weapon/model.onnx` (plus its 117 external tensor files) were deployed.
- `M. Runtime error?` — Predicted with certainty from code + file-absence evidence: `createModelSession` (`app/vision.ts:97`) would throw on `ort.InferenceSession.create('/models/weapon/model.onnx?v=...', ...)` because that URL 404s. **RUNTIME VERIFICATION BLOCKED**: this session did not launch a browser against the dev server to directly observe the console/network 404, because `app/vision.ts` requires a live camera/canvas/WebGPU|WASM browser context (`app/page.tsx` calls `navigator.mediaDevices.getUserMedia`), which needs either physical camera hardware or a mocked getUserMedia stream, and doing so risks incidental production-file edits or long dev-server setup — outside this audit's "do not fix / minimal footprint" mandate. This is a static-evidence-only conclusion for this item, though it is a deterministic HTTP-404-on-a-known-missing-file case, not a guess.
- `N. Real code path in normal camera operation?` — No. Confirmed by the trace above: `dangerous` cannot become non-empty in the current deployed build.

Exact call path: see "Trace of line 1240's label variable" above.

Model: `public/models/weapon/model.onnx` — absent.

Runtime: Predicted 404 on model fetch (not directly observed this session — RUNTIME VERIFICATION BLOCKED, reason above).

Reason: Weapon model binary missing from `public/models/weapon/`; `ensureModel('weapon', ...)` throws and is swallowed by `loadOptionalModels()`'s try/catch, so `sessionsRef.current.weapon` is never populated in any production session.

---

## holding_weapon

**Status: DEAD CODE** (same root cause as fighting — same model, same call path).

A. Label declared: `Cầm vũ khí` (classId 8) in `manifest.json:weapon.classes` only.
B. Recognition logic: same `filterDangerousDetections`/`dangerous` pipeline as fighting; classId 8 gets an extra rule at `app/vision.ts:526` (`if (item.classId === 8 && conflictingPhones.some(p => p.score >= 0.45)) return false;` — a person-object/phone conflict-resolution heuristic, i.e. the only "spatial association" logic that exists for this class, and it's a *suppression* rule, not the primary detector).
C-N: Identical trace and identical root cause as fighting — same `sessionsRef.current.weapon` dependency, same permanent 404.

**Weapon-object-detection vs person-holding-weapon-behavior, as explicitly asked to distinguish:**
- Weapon *object* detection: intended to come from the same absent `weapon/model.onnx` YOLO detector (classes `Súng`/`Súng ngắn`/`Dao` = gun/pistol/knife). **Absent.**
- Person-*holding*-weapon *behavior*: `dangerBelongsToPerson()` (`app/vision.ts:498-514`) does real proximity/overlap geometry against `people` boxes for classIds `[0, 5, 6, 7, 8]` — this is genuine person-object spatial association code, correctly written, hand/wrist-level ("upper 48% of person height" for masks, `overlapRatio >= 0.12` for others) — but it is fed by the same absent detector, so it never executes on real detections either. **There is no separate hand/wrist-keypoint or track-persistence association for weapon-holding beyond this bbox-overlap heuristic — no pose-based hand localization is used anywhere in `app/`.**

Exact call path: identical structure to fighting, substituting classId 8 (`Cầm vũ khí`).

Model: `public/models/weapon/model.onnx` — absent.

Runtime: RUNTIME VERIFICATION BLOCKED (same reason as fighting).

Reason: Same missing binary; additionally, `holding_weapon` is a single enum-like string label attached to one YOLO class output, not a distinct fusion of {weapon detector} + {person-object association} + {hand/wrist proximity} + {tracked temporal persistence} as separate signals — the spec in this task's own definition of "working feature" (§9) is not met even structurally, independent of the missing binary.

---

## punching

**Status: DEAD CODE** (weapon-model dependent path) **and separately: OFFLINE/SHADOW ONLY for the temporal-pose alternative** (see `temporal_lr_v2` section — that model exists and was trained on a `punching` class, but has zero production consumers).

A. Label declared: `Đấm` (classId 5) in `manifest.json:weapon.classes`. Also `"punching"` as an English-taxonomy string, but only inside `training/` (dataset/report files), never inside `app/` or `lib/`.
B. Recognition logic (production path): Same `dangerous`/`filterDangerousDetections` pipeline; classId 5 goes through the `[5, 6, 7].includes(item.classId)` branch requiring `actionMotionConfirmed` (Wi-Fi CSI motion fusion OR visual-motion threshold, `app/page.tsx:1156-1161`) before being admitted into `dangerous` at all — this is a genuine extra temporal-motion gate specific to action classes 5/6/7, on top of the model output.
C-N: Same weapon-model absence root cause — `runModel(..., sessionsRef.current.weapon, ...)` is the sole producer of classId-5 candidates, and that session never loads.
- Pose/keypoint check specific to punching (explicitly requested): **NONE in the production runtime.** `app/vision.ts` and `app/page.tsx` contain zero MediaPipe/pose imports. Punching detection in production, if the weapon model existed, would be a single-frame bbox+class-score decision from a YOLO detector, not a motion/pose classifier.
- `temporal_lr_v2` (the actual pose-based punching classifier trained in a prior session) is NOT imported by any file under `app/` or `lib/` (confirmed: `grep -rn "temporal_lr\|temporal-lr" app lib` → 0 matches; only `training/` and `reports/` reference it, both offline Python paths). See dedicated section below.

Exact call path: identical structure to fighting, substituting classId 5 (`Đấm`) plus the extra `actionMotionConfirmed` gate.

Model: (a) `public/models/weapon/model.onnx` classId 5 — absent; (b) `training/checkpoints/temporal_lr_v2.json` — exists on disk but has no code path connecting it to `app/`.

Runtime: RUNTIME VERIFICATION BLOCKED (same reason).

Reason: Missing weapon-model binary (production path) + temporal_lr_v2 never wired into any app code (alternative path) — both routes to a live "punching" alert are non-functional, for different reasons, and neither has been connected to the other.

---

## slapping

**Status: DEAD CODE.** Same root cause as fighting/punching.

A. Label declared: `Tát` (classId 6) in `manifest.json:weapon.classes`.
B-N: Identical trace and identical root cause (missing `weapon/model.onnx`) as fighting, substituting classId 6. Same `actionMotionConfirmed` motion-gate requirement as punching (both classId 5 and 6 share the `[5,6,7].includes(item.classId)` branch, `app/page.tsx:1157-1161`).
No pose/keypoint logic in production for this class either (same as punching — zero MediaPipe usage in `app/`).

Exact call path: identical to fighting/punching, substituting classId 6 (`Tát`).

Model: `public/models/weapon/model.onnx` classId 6 — absent.

Runtime: RUNTIME VERIFICATION BLOCKED (same reason).

Reason: Missing weapon-model binary.

---

## temporal_lr_v2

**Production integrated: NO.**

Evidence:
- File exists: `training/checkpoints/temporal_lr_v2.json` (verified present on disk this session; gitignored, not committed — confirmed via `.gitignore` rule and `git status`).
- Full-repo search `grep -rn "temporal_lr\|temporal-lr" app lib` (this session) → **0 matches** in any file under `app/` or `lib/` — the only references anywhere are in `training/*.py` (training/eval scripts), `reports/candidate-temporal-lr-v2/*` (offline evaluation reports), and `datasets/DATASET_STATUS.json` (a status/manifest file, not runtime code).
- No import, no `fetch()`, no dynamic `import()`, no API route serving this JSON to the browser exists anywhere in `app/api/`.
- Full path camera → pose → temporal_lr_v2 → punching → alert: **does not exist**. There is no pose-extraction call anywhere in `app/` (confirmed — see Pose section), so even the first link of that chain is absent, independent of the model-wiring question.

**TEMPORAL MODEL = OFFLINE/SHADOW ONLY** (per this task's own required phrasing) — more precisely, it is not even wired into a shadow-mode comparison; `lib/ai/shadow-mode.ts`'s `compareShadowPrediction()` is a generic two-prediction diff helper with no caller anywhere in `app/`, and it does not reference `temporal_lr_v2` in any way. The model is purely a standalone offline training artifact at this time.

---

## Pose

**Production integrated: NO.**

Evidence:
- `grep`-level search of `app/` and `lib/` for any MediaPipe, pose, keypoint, or landmark reference: only match found is `training/extract_pose.py` (a Python offline script, not part of the Next.js app) and the `.task` model file `training/models/pose_landmarker_lite.task`, which is never referenced from any `.ts`/`.tsx` file (confirmed: `find . -iname "*.task" -not -path "*/node_modules/*"` → only the one file under `training/models/`, and a full-repo TS/TSX search for `.onnx`/model-loading code shows only `app/vision.ts:79` referencing the COCO model).
- Production posture logic is confirmed, by direct code read, to be `inferCoarsePosture()` (`app/vision.ts:214-240`): pure bounding-box height/width ratio thresholding (`standingRatio = 2.3`) with no keypoints, no skeleton, no per-joint confidence of any kind.
- This directly matters for punching/slapping/fighting: none of those behaviors have any pose-based signal in production even in principle — they depend 100% on the single missing weapon-model's raw bbox+class output, with no keypoint corroboration layer at all.

---

## Model Inventory

| Model | Path | Exists | Loaded by production | Purpose |
|---|---|---|---|---|
| COCO detector | `public/models/coco/model.onnx` | **YES** (12,851,049 bytes, verified this session) | YES — `phone` and `posture` `ManifestEntry`s are both runtime-overridden to point at this file (`app/vision.ts:79-82`) | Generic 80-class object detector; only `person` (0) and `cell phone` (67) classes are used |
| Phone (declared) | `public/models/phone/model.onnx` | NO | N/A — manifest URL is overridden before use, this path is never fetched | Declared only; dead manifest entry |
| Posture (declared) | `public/models/posture/model.onnx` | NO | N/A — same override as above | Declared only; dead manifest entry |
| Phone fallback | `public/models/phoneFallback/model.onnx` + 117 external tensor files | NO (verified this session: directory does not exist) | NO — `ensureModel('phoneFallback', ...)` throws, caught by `loadOptionalModels()` | Would provide close-up phone detection when the main COCO phone-class misses; currently non-functional |
| Weapon/behavior | `public/models/weapon/model.onnx` + 117 external tensor files | NO (verified this session: directory does not exist) | NO — `ensureModel('weapon', ...)` throws, caught by `loadOptionalModels()` | Declared 9-class detector (mask/gun/pistol/knife/person/punch/slap/violence/holding-weapon); this is the SOLE intended source for fighting/holding_weapon/punching/slapping |
| MediaPipe Pose Landmarker Lite | `training/models/pose_landmarker_lite.task` | YES (offline training asset only) | NO — never referenced from `app/` or `lib/` | Used only by `training/extract_pose.py` for the offline dataset/candidate-classifier pipeline |
| `temporal_lr_v2` checkpoint | `training/checkpoints/temporal_lr_v2.json` | YES (gitignored, local only) | NO — zero references in `app/` or `lib/` | Offline 4-class (hard-negatives/punching/running/walking) pose-sequence classifier; not connected to any runtime code |

No CDN/remote-URL/IndexedDB/environment-variable/API-provided model loader mechanism was found anywhere in the codebase (`app/vision.ts:createModelSession` only ever fetches from the fixed relative path in `manifest[key].url`, always under `/models/...`, versioned with a static build-time string `MODEL_ASSET_VERSION` — no dynamic remote source exists to check).

## Runtime Evidence

**RUNTIME VERIFICATION BLOCKED.** Reason: exercising the actual browser console/network tab requires launching a live browser session against `getUserMedia`-backed video (or a mocked media stream) through the Next.js dev server, which was judged out of scope for a strict "do not fix / do not modify runtime state / minimize footprint" audit — spinning up a dev server and driving a headless browser is itself non-trivial setup that risks incidental changes and was not pre-approved for this audit-only session. All conclusions above are therefore **static code + file-system evidence**, but they are deterministic (a missing file causing a fetch failure is not probabilistic), not inferred from behavior "possibly" happening.

## Final Verdict

Fighting, holding_weapon, punching, and slapping share one single point of failure: `public/models/weapon/model.onnx` (plus its 117 external tensor files) is declared in `public/models/manifest.json` and correctly wired into `ensureModel()`/`loadOptionalModels()`/`inferenceLoop()`/`filterDangerousDetections()`/the `dangerous` array/the temporal-confirmation logic/`saveAlert()` — but the binary itself has never existed in this repository or its git history (confirmed again this session). The result is not a subtle bug: it is a complete, deterministic, always-on absence of these four alerts in every production deployment. The offline `temporal_lr_v2` pose classifier trained in a previous session is a completely separate, disconnected artifact with zero wiring into the app and zero pose extraction happening in the browser runtime at all.

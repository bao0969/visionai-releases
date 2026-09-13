# BEHAVIOR ACCURACY MILESTONE REPORT

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](../docs/measurement-status.md).

Date: 2026-09-04
Branch: `main`

## Scope

This milestone audited the behavior-recognition pipelines, added per-track temporal stabilization for existing posture and phone rules, evaluated the existing `temporal_lr_v2` dynamic-action candidate for production punching, made unavailable behavior paths fail closed, and prepared a real-CCTV validation gate for the standalone knife detector. It did not modify RTSP code, persistence adapters, alert-history/video-search schemas, or historical event labels.

## Punching

### Previous implementation

Punching was mapped to class ID 5 of the optional nine-class `weapon` ONNX model. The referenced production model file was absent, so the optional-model load failed and the punching path produced no valid inference. The UI nevertheless presented punching among active protection capabilities.

### Dynamic-action classifier audit and integration decision

`temporal_lr_v2` was audited as the available dynamic-action candidate. Its checkpoint and committed evaluation are internally reproducible, but it was **not integrated into the production inference path** because its production contract and external validity are insufficient. Production punching is now explicitly unavailable and does not fall back to the missing weapon detector.

A detailed audit is in `reports/temporal-lr-v2-production-audit.md`.

### temporal_lr_v2 provenance

- Data: KTH Actions only; 599 staged source clips, 25 people, 160×120 at 25 FPS.
- Class mapping: KTH `boxing` → `punching`; `handclapping`/`handwaving` → hard negatives; jogging/running and walking retain those classes.
- Source records are marked `unreviewed_public_dataset`.
- License recorded by the repository as free for research use; suitability for the intended production distribution has not been established.
- Split: 408 train, 95 validation, 96 test source clips. Person IDs are disjoint across all splits. The overlap check was independently repeated and passed.
- Generated data: 12,627 windows, all single-person with `track_id=0`.

### Input/preprocessing contract

The model requires 32 frames of MediaPipe Pose output. Each frame contains 33 landmarks × `[x,y,z,visibility]` = 132 values. Temporal mean, standard deviation, and mean absolute frame delta produce 396 features, standardized using train-set mean and standard deviation and classified by four-way multinomial logistic regression.

Production has no MediaPipe pose runtime, no matching 33-landmark extraction path, and no validated per-track sequence assembler. Its current posture pipeline produces person boxes, not pose landmarks. The training sequence builder always selects the first detected person and does not test multiple-person association or track switching.

### Baseline metrics

The committed evaluation was rerun from the committed checkpoint and sequence data. Its output was byte-identical to the committed report. On the KTH held-out windows:

- Threshold 0.30: punching precision 0.9357, recall 0.7339, F1 0.8226, FP 22, FN 116.
- Threshold 0.40: precision 0.9589, recall 0.6950, F1 0.8059, FP 13, FN 133.
- Threshold 0.50: precision 0.9692, recall 0.6491, F1 0.7775, FP 9, FN 153.

These are KTH candidate metrics, not CCTV production metrics. They do not establish accuracy on real punches, office cameras, multiple people, occlusion, low light, or track switches.

### Production integration

Not deployed. Punching is represented by the explicit fail-closed capability contract in `lib/ai/behavior-capabilities.ts`; the web application does not fetch or execute `weapon/model.onnx` and cannot emit a punching alert from that missing model.

### Tests

The required positive punching, non-punching arm movement, multiple-person, track-switching, transient-motion, and cleanup tests were not fabricated against synthetic keypoints. Without a matching production pose extractor and reviewed CCTV sequences, such tests would validate glue code rather than model accuracy. This is recorded as a blocker rather than forced into a false PASS.

### Limitations

- Domain mismatch: staged KTH boxing is not representative CCTV punching.
- No multi-person or track-switch examples in the candidate data.
- No production pose preprocessing contract.
- License suitability for production distribution unresolved.
- No target-desktop latency, CPU/GPU, or memory benchmark.

## Fighting

Status: **Unavailable, explicit fail-closed.** No valid production model exists. The application no longer fetches the missing weapon model, emits fighting alerts from it, or presents fighting as an active capability. Historical event labels/data are retained.

## Holding weapon

Status: **Unavailable, explicit fail-closed.** No valid production model exists. The standalone knife detector remains independent; a detected knife near a person is still an AI-detection-plus-geometric-rule claim, not a generic trained `holding_weapon` classifier. Historical event labels/data are retained.

## Slapping

Status: **Unavailable, explicit fail-closed.** No valid production model exists. No model confidence or alert is synthesized. Historical event labels/data are retained.

## Knife

### Current metric

The deployed standalone knife detector is unchanged. On the existing stock-photo held-out set, the independent rescorer reported TP 62, FP 33, FN 49, precision 0.653, recall 0.559, F1 0.602 at IoU ≥ 0.5 and confidence ≥ 0.25. Ultralytics validation reported precision 0.668 and recall 0.596. These are stock-photo metrics and were not used for additional threshold tuning in this milestone. Production threshold remains 0.45.

### CCTV validation status

**DATA_GAP.** No reviewed real-CCTV knife footage exists in the repository, so no CCTV TP/FP/FN, precision, recall, or F1 is reported.

`training/evaluate_cctv_knife.py` now provides a strict evaluator for the deployed ONNX detector. It:

- accepts still images or timestamped frames in MP4/AVI/MOV/MKV/WebM clips;
- requires human-reviewed pixel-space knife boxes;
- performs one-to-one IoU matching and reports TP/FP/FN, precision, recall, and F1;
- reports distance, occlusion, and lighting slices when metadata is supplied;
- exports false-positive hard negatives for review without automatically relabeling data;
- fails with `DATA_GAP` rather than inventing metrics when no reviewed records exist.

The evaluator metric/parser contract is covered by Python unit tests. Model inference was not run in this environment because real CCTV input is absent and the optional `ultralytics` runtime is not installed.

### Exact user data needed

Provide legally usable, human-reviewed footage from representative target cameras:

- image: JPG/JPEG/PNG/BMP/WebP; or clip: MP4/AVI/MOV/MKV/WebM;
- for each evaluated image or timestamped clip frame, a unique ID and every knife bounding box `[x1,y1,x2,y2]` in pixels;
- negative frames with `objects: []`, especially phones, bottles, pens, scissors, cutlery, tools, reflections, posters, and empty scenes;
- metadata per frame: `distance` (`near`/`medium`/`far`/`unknown`), `occlusion` (`none`/`partial`/`heavy`), and `lighting` (`day`/`indoor`/`low`/`backlit` or another consistent vocabulary);
- preferably `camera_angle`, camera/session ID, and `hard_negative: true` for known confusers;
- data splits must be separated by camera session/person, not random adjacent frames from the same clip.

An exact JSONL template is at `datasets/camera-real/knife-cctv-manifest.example.jsonl`.

## Posture

Status: **Integrated and retained** (`e8c96bc`). `lib/ai/posture-stabilizer.ts` associates people with short-lived IoU tracks and applies the existing temporal-state majority vote per track. A single ambiguous frame no longer immediately flips an established posture. Track state is reset on camera reset and discarded after tracker expiry. No new accuracy metric is claimed because no labeled real-camera posture set exists.

## Phone

Status: **Integrated and retained** (`a862d55`). `lib/ai/phone-hold-tracker.ts` keys the minimum-duration confirmation timer to the associated person track, preventing another person from inheriting or resetting a scene-global timer. Alert copy/schema and single-person behavior remain compatible. No new accuracy metric is claimed because no labeled real-camera phone-use set exists.

## Regression verification

Final verification after cleanup:

- Targeted behavior tests: 33/33 web tests passed.
- Targeted CCTV evaluator tests: 4/4 Python tests passed.
- Full web suite: 156/156 passed.
- Full Python suite: 30/30 passed.
- `npx tsc --noEmit`: passed with no TypeScript errors.
- `pnpm run build:vercel`: passed; optimized production build compiled and all 17 static pages generated.
- Diff-scope, credential/secret, branch-isolation, and clean-working-tree checks were performed during finalization.

## Compatibility and scope

- Alert and video-search schemas were not changed.
- Historical behavior labels/event types were not deleted.
- Turso/SQLite adapter files and semantics were not changed.
- No RTSP/camera-wall files were changed; `research/github-upgrades-20260903` remains untouched at its existing commit.
- No real credentials, secrets, or environment files were added.

## Remaining blockers

1. Punching: approved production pose runtime with exact MediaPipe 33×4 contract; per-track sequence assembly; representative human-reviewed CCTV punching/confuser footage; target-hardware performance evidence; license clarification.
2. Knife: representative human-reviewed CCTV footage and annotations as described above, plus the optional evaluator runtime for actual inference.
3. Posture/phone: reviewed real-camera golden sets for quantitative before/after accuracy measurement.
4. Fighting, generic holding-weapon, and slapping: no valid production models by architectural decision; new model work is outside this milestone.

## Verdict

**PARTIAL.** The milestone accurately disables invalid runtime claims, preserves the verified posture/phone fixes, reproduces and rejects an unfit punching candidate instead of deploying it, and prepares a tested CCTV knife evaluation gate. Production punching and CCTV detector validation remain blocked by model-contract, data, license, and physical-validation gaps.

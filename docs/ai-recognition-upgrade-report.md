# === VISIONAI AI RECOGNITION UPGRADE ===

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](./measurement-status.md).

Ngày: 2026-08-27

## 1. Current architecture

Baseline production vẫn là COCO ONNX trong browser (WebGPU/WASM fallback) + bbox posture heuristic + object/person geometry + temporal/spatial rules. Weapon và phoneFallback code tồn tại nhưng binary assets thiếu trong repository. Chi tiết đầy đủ: `docs/ai-recognition-audit.md`.

## 2. Problems found

- Chỉ một binary COCO có thật; weapon/phoneFallback assets trong manifest bị thiếu.
- Posture là bbox aspect ratio, không phải pose estimation.
- Không có real-camera dataset, ground truth, baseline metrics, calibration hoặc false alarms/hour.
- Phone association chưa chứng minh actual phone use.
- Tracker cũ chỉ phục vụ intrusion zone.
- Alert evidence/localStorage chưa có feedback/review lifecycle.
- SQLite process-local không durable trên Vercel serverless.
- Không có CUDA/PyTorch/Ultralytics tại máy audit.

## 3. Dataset

- Samples thực: **0**.
- Reviewed samples: **0**.
- Train/val/test: **0/0/0**.
- Hard negatives: **0**.
- Classes đã định nghĩa trong schema/docs: person/phone/posture/weapon/danger/behavior, gồm unknown/occluded và behavior `normal`.
- Cấu trúc `datasets/raw, extracted, labeled, train, val, test, hard-negatives, metadata` đã tạo.
- Pipeline validate/dedupe/split theo session/video/time-window đã tạo và test.
- Không có sample internet giả hoặc sample fixture nào được tính vào báo cáo.

## 4. Models evaluated

- Binary COCO hiện tại: chỉ kiểm tra shape/runtime synthetic, chưa đánh giá accuracy.
- MediaPipe Pose Landmarker Lite: research candidate; **NOT DOWNLOADED / NOT EVALUATED**.
- YOLO11n-pose: research candidate; **NOT EVALUATED**, có ràng buộc license cần quyết định.
- MoveNet: research candidate; **NOT EVALUATED**.

## 5. Benchmark BEFORE

- Precision: **NOT BENCHMARKED**
- Recall: **NOT BENCHMARKED**
- F1: **NOT BENCHMARKED**
- False positives/hour: **NOT BENCHMARKED**
- False negatives: **NOT BENCHMARKED**
- Production latency/FPS: **NOT BENCHMARKED**
- Synthetic COCO WASM warmup trên máy audit: khoảng 212ms/zero tensor; không phải production FPS.

## 6. Benchmark AFTER

**NOT BENCHMARKED.** Không có model mới được train/promote và chưa có independent camera test set. Không tuyên bố accuracy đã tăng.

## 7. Posture

- Production: bbox heuristic giữ nguyên làm fallback.
- Candidate architecture: UNKNOWN + standing/sitting/bending/squatting + temporal 3-vote state per track.
- Pose model thật: **NOT INTEGRATED** vì chưa có camera test set để benchmark/promote.
- `bbox heuristic vs pose estimation`: **NOT BENCHMARKED**.

## 8. Phone behavior

- Production detector/rules giữ nguyên.
- Candidate fusion kết hợp phone detection, person association, wrist proximity, temporal persistence, pose confidence và optional head attention.
- Phone trên bàn bị chặn trong unit test candidate.
- Actual phone-use accuracy: **NOT BENCHMARKED**; candidate chưa nối production alerts.

## 9. Weapon

Per-class result cho mask/gun/handgun/knife/punch/slap/violence/holding_weapon: **NOT TESTABLE**. Lý do: weapon binary thiếu và test set thực bằng 0. Không thay threshold mới.

## 10. Behavior recognition

- Pure architecture foundations: per-track temporal state, phone-use fusion, person tracker, behavior sequence dataset folders, `normal`/hard-negatives.
- Confusion matrix/F1 per behavior: **NOT BENCHMARKED**.
- Không train action model vì không có reviewed sequence data.

## 11. Performance

- 1 camera: production metric **NOT BENCHMARKED**.
- 2 camera: **NOT SUPPORTED/NOT BENCHMARKED**.
- 4 camera: **NOT SUPPORTED/NOT BENCHMARKED**.
- RAW vs UNDISTORTED: **NOT BENCHMARKED**; lens correction mặc định OFF.
- Imou Cloud vs RTSP: **NOT BENCHMARKED** vì chưa có paired labeled recordings/RTSP credentials.

## 12. Files added

Nhóm chính:

- `docs/ai-recognition-audit.md`
- `docs/pose-model-candidates.md`
- `docs/ai-recognition-upgrade-report.md`
- `datasets/**` schema/README/empty directory structure
- `behavior-dataset/**` empty class structure/README
- `training/prepare_dataset.py`, `benchmark.py`, `evaluate.py`, `train.py`, `export_onnx.py`, `dataset.yaml`, configs/README
- `reports/model-evaluation.json`, `reports/model-evaluation.md`
- `lib/ai-review/**` feedback/hard-example/export core + tests
- `lib/ai/**` camera profile, temporal state, behavior fusion, lightweight person tracker, shadow helper + tests
- `app/alert-feedback.ts`, `app/alert-feedback.test.ts`
- `tests/test_prepare_dataset.py`, `test_benchmark.py`, `test_training_entrypoints.py`

## 13. Files modified

- `app/page.tsx`: additive alert feedback UI/local reviewed export; optional AlertRecord metadata.
- `app/globals.css`: feedback UI styles.
- `package.json`: include new tests in `test:web`.
- `.gitignore`: Python generated files.

## 14. Files removed

**NONE**.

## 15. Training status

**NOT TRAINED**.

Reasons:

- Real reviewed dataset: 0 samples.
- Train/val/test: 0/0/0.
- No NVIDIA/CUDA detected.
- PyTorch/Ultralytics not installed.
- No locally supplied base checkpoint.

Training scripts fail closed with `NOT TRAINED`; they do not auto-download or fabricate output.

## 16. Remaining problems

1. Cần thu/labeled dữ liệu thật từ Imou/RTSP đúng camera, người, ánh sáng và góc nhìn.
2. Cần khôi phục/provide weapon model assets hoặc loại manifest claim trong một migration có kiểm soát.
3. Cần pose binary có license phù hợp và shadow benchmark.
4. Candidate tracker hiện là lightweight IoU, chưa phải ByteTrack và chưa production-integrated.
5. Cần prediction confidence/model version trong AlertRecord để active learning near-threshold/model-disagreement có dữ liệu thật.
6. Cần durable review store nếu muốn đồng bộ feedback giữa thiết bị; hiện local browser export là nguồn có thật và không giả durability Vercel.
7. Cần raw evidence/frame sequence, không chỉ JPEG annotated 480px, để train chất lượng.
8. Cần paired Imou/RTSP recordings và lens calibration để benchmark source/lens.
9. Chưa có dashboard/inference 2/4 camera.

## 17. Recommended next iteration

1. Dùng UI feedback mới để thu reviewed positives/negatives từ camera thật.
2. Export JSONL; chuyển evidence vào `datasets/raw`, bổ sung session/video metadata và human labels.
3. Dedupe/split leakage-safe; khóa independent test set.
4. Chạy baseline COCO/heuristic evaluator để có BEFORE metrics + false alarms/hour.
5. Chạy MediaPipe Pose Lite trong shadow mode trên cùng test set; chỉ promote nếu F1/false alarms và p95 latency tốt hơn.
6. Sau đủ behavior sequences, benchmark rule engine trước; chỉ train ST-GCN/temporal model nếu rule engine không đủ.
7. Đánh giá weapon bằng dedicated positives/hard-negatives; calibration threshold từ validation sweep, không chỉnh cảm tính.

## Verdict

- P0 audit/dataset/evaluation/feedback/hard-example infrastructure: **IMPLEMENTED AND SOFTWARE-TESTED**.
- P1 architecture foundations: **IMPLEMENTED BUT NOT PRODUCTION-INTEGRATED / NOT ACCURACY-BENCHMARKED**.
- New AI model accuracy improvement: **NOT PROVEN**.
- Overall specification completion: **PARTIAL**.
- Production model promotion: **NONE**; current COCO/heuristics remain fallback/authority.

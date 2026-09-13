# VisionAI AI Recognition Audit

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](./measurement-status.md).

Ngày audit: 2026-08-27  
Repository: `C:/Users/DP-IT/Downloads/du-an`  
HEAD khi bắt đầu audit: `a38c57e`  
Phạm vi: AI inference, video input, event/search, alert/evidence, RTSP/Imou, model assets, tests, dataset/training/evaluation infrastructure.

## 1. Kết luận điều hành

Trạng thái baseline AI hiện tại: **PARTIAL / NOT BENCHMARKED**.

- Production chắc chắn có một binary model duy nhất: `public/models/coco/model.onnx` (12,851,049 bytes, SHA-256 `b2bc52f40e8e1c532427d5bde3575a5d5b571b739fab2c6df443733ed1589cbd`).
- Binary này được dùng lại cho `phone` và `posture`. `posture` không phải pose model: COCO chỉ phát hiện `person`, sau đó code phân loại ngồi/đứng bằng tỷ lệ bbox.
- `phoneFallback` và `weapon` được khai báo trong manifest nhưng binary chính và 117 external tensors của mỗi model không tồn tại trong checkout/Git history. Chúng là optional nên app vẫn khởi động, nhưng production path có thể luôn fail-load hai model này.
- Không có dataset thực tế, ground truth, train/val/test split, benchmark precision/recall/F1/mAP, threshold calibration, false alarms/hour, shadow mode, model registry hay provenance đầy đủ.
- Tracking hiện có chỉ là IoU tracker cục bộ cho vùng xâm nhập; không phải person tracker dùng chung cho behavior.
- Evidence hiện là JPEG 480px trong localStorage/SQLite, không có video clip, raw frame chuẩn để train, review labels hay feedback loop.
- Vì không có test set độc lập, mọi threshold production hiện tại đều **chưa được chứng minh bằng dữ liệu**. Build/test pass không chứng minh accuracy.

## 2. Model inventory và provenance

### 2.1 Binary thực có trên filesystem

| Asset | Kích thước | Hash/shape đã xác minh | Trạng thái |
|---|---:|---|---|
| `public/models/coco/model.onnx` | 12,851,049 bytes | SHA-256 ở trên; input `[1,3,640,640]`; output `[1,84,8400]` | Có thật |
| `public/models/manifest.json` | 22,966 bytes | khai báo 4 logical models | Có thật |
| `public/models/phone/model.onnx` | - | manifest URL בלבד | Thiếu |
| `public/models/posture/model.onnx` | - | runtime không dùng URL này | Thiếu; được runtime override sang COCO |
| `public/models/phoneFallback/model.onnx` + 117 tensors | - | manifest metadata בלבד | Thiếu |
| `public/models/weapon/model.onnx` + 117 tensors | - | manifest metadata בלבד | Thiếu |

Lịch sử Git xác nhận COCO được thêm tại commit `d8aff32`; phone/posture cũ từng được phục hồi rồi phone bị xóa và posture đổi tên thành COCO. Weapon/phoneFallback chưa từng có binary tracked. `scripts/export_web_models.py` kỳ vọng nguồn `models/weapon_best.onnx` và `models/phone_fallback_coco.onnx`, nhưng nguồn này không tồn tại trong repository.

### 2.2 Binary COCO thật

Đọc trực tiếp bằng ONNX Runtime Web/WASM, không tin manifest:

```text
input name: images
input dtype/shape: float32 [1, 3, 640, 640]
output name: output0
output dtype/shape: float32 [1, 84, 8400]
```

Đây là output kiểu YOLO: 4 tọa độ box + 80 class scores, 8,400 candidates. Một warmup synthetic zero-tensor trên CPU/WASM máy audit mất khoảng **212 ms**. Số này không gồm decode, canvas copy, preprocessing, NMS hay browser video; không được coi là production FPS.

## 3. Luồng inference production

### 3.1 Runtime/model loading

- `app/vision.ts:54-69`: tải `onnxruntime-web/webgpu`; ưu tiên WebGPU, WASM fallback.
- WASM proxy worker được bật khi không có WebGPU để tránh `session.run()` chặn main thread đang cấp HLS buffer.
- `app/vision.ts:97-175`: session WebGPU trước; nếu fail thì WASM. Worker có warmup timeout 20s; fail-soft về main-thread WASM.
- `app/vision.ts:72-90`: manifest được tải `no-store`; runtime ghi đè:
  - `phone` -> COCO, threshold `0.22`, classes COCO.
  - `posture` -> cùng COCO session, threshold `0.30`, classes COCO.
- `app/page.tsx:608-645`: session dùng cùng URL được reuse. Phone/posture thực tế dùng cùng một session COCO. Weapon/phoneFallback optional; load lỗi chỉ ghi console/UI và không chặn app.

### 3.2 Frame scheduling/FPS

- `app/page.tsx:938+`: một vòng async tuần tự; không có fixed target FPS.
- `fps` UI = `1000 / thời gian giữa thời điểm bắt đầu hai inference cycle`, không phải decoded/display FPS và không đo dropped frames.
- Frame AI được resize sao cho width tối đa 960, giữ aspect ratio.
- Phone chạy mỗi cycle.
- Posture/person chạy cycle lẻ hoặc khi cache rỗng.
- Phone fallback chạy cycle chẵn khi phone chính không thấy.
- Weapon chạy mỗi cycle thứ 3, hoặc liên tục khi cycle trước có candidate.
- Loop hẹn cycle kế tiếp sau khi toàn bộ work hoàn tất; do đó inference rate phụ thuộc hardware/model count. Không có benchmark 1/2/4 camera.

### 3.3 Preprocessing

`app/vision.ts:330-380`:

1. Reuse letterbox canvas theo input size.
2. Scale giữ aspect ratio vào 640x640 (COCO) hoặc manifest size.
3. Padding màu xám 114 tương đương (`#727272`).
4. RGBA -> planar RGB float32 CHW, normalize `/255`.
5. Input tensor `[1,3,size,size]`.

Không có lens undistortion, mean/std normalization hoặc per-camera profile.

### 3.4 Postprocessing

`app/vision.ts:381-420`:

- Hỗ trợ output channel-first `[1,C,N]` hoặc point-first `[1,N,C]`.
- Với mỗi candidate, lấy class score lớn nhất trong allowlist.
- Không nhân objectness riêng; phù hợp output 84 = 4 + 80 của binary hiện có.
- Bỏ candidate dưới `spec.threshold`.
- Chuyển box từ letterbox về source coordinates và clamp.
- Class-wise NMS tại IoU `0.45`, tối đa 40 detection, xét tối đa 240 candidate điểm cao nhất.

### 3.5 Threshold hiện tại

- Phone COCO: `0.22` (runtime override).
- Person cho posture: `0.30` (runtime override).
- Phone fallback: manifest `0.10`, people filter `>=0.20`, phone filter `>=0.10`, thêm geometry filters.
- Weapon manifest: `0.25`, sau đó per-class filter:
  - Che mặt 0.80
  - Súng 0.82
  - Súng ngắn 0.70
  - Dao 0.78
  - Đấm 0.78
  - Tát 0.65
  - Bạo lực 0.65
  - Cầm vũ khí 0.80

**Không threshold nào ở trên được chọn bằng validation sweep trên dataset độc lập.** Một số được điều chỉnh theo lỗi đơn lẻ đã báo cáo. Baseline calibration status: **NOT BENCHMARKED**.

## 4. Person, posture, phone, weapon và behavior

### 4.1 Person

COCO class 0, threshold 0.30. `deduplicatePeople` thực hiện NMS class-agnostic riêng tại IoU 0.55 để tránh đếm một người hai lần.

Điểm yếu: person xa/rìa/che khuất chịu ảnh hưởng của resize 640, fisheye và detector COCO tổng quát; chưa có benchmark theo near/medium/far, center/edge, occluded.

### 4.2 Posture

`inferCoarsePosture` không có keypoint. Logic:

- bbox quá hẹp so với frame (`width/frameWidth < 0.06`) -> ngồi.
- còn lại nếu `height/width >= 2.3` -> đứng; ngược lại ngồi.

Đây là heuristic đã có regression tests cho hai ảnh người dùng báo sai, nhưng không có test set. Không có `unknown`, bending, squatting, lying, transition, skeleton confidence hay temporal state per-person. Một threshold đơn không thể tổng quát qua góc fisheye/occlusion.

### 4.3 Phone vs using-phone

- Phone detector chỉ chứng minh có vật COCO class 67.
- `associatePhonesToPeople` dùng center/overlap/normalized distance trong cùng frame và nearest candidate.
- Không có wrist proximity, head direction, pose confidence, persistent track ID hay phone-on-desk classifier.
- `classifyPhoneUse` coi phone được association vào person là held; nếu posture class 0 thì sitting-phone.
- Alert sitting-phone yêu cầu tồn tại 1,500ms, nhưng timer toàn cảnh, không gắn track/person. Đổi người có thể ảnh hưởng continuity.

Kết luận: production hiện phân biệt một phần `phone detected` và `phone associated with person`, nhưng chưa chứng minh `actual phone use`.

### 4.4 Weapon/danger

Nếu optional model load được:

- Lọc 8 danger class, bỏ class person.
- Per-class threshold.
- Hành động/che mặt/cầm vũ khí phải gần hoặc overlap person.
- Knife/holding-weapon bị loại nếu conflict với phone theo rules.
- Spatial confirmation yêu cầu cùng semantic class-group và IoU qua hai lần scan.
- Temporal confirmation: 500-1,800ms tùy class; action cần camera motion hoặc Wi-Fi high-motion.
- Danger timer theo semantic key + spatial object matching; incident reminder 60s.

Nhưng binary weapon thiếu, nên khả năng này hiện **IMPLEMENTED BUT NOT DEPLOYABLE FROM THIS REPOSITORY**. Unit tests dùng detection objects giả lập; không chạy model weapon thật.

### 4.5 Behavior

Hiện behavior là rules nối detector + geometry + timer:

- sitting-phone
- weapon/danger classes nếu model có
- crowd >=4 người trong 4s
- intrusion-zone với IoU tracker và dwell confirmation
- camera-quality warnings

Không có behavior engine riêng, sequence model, per-track state, confidence fusion có calibration, confusion matrix hay behavior dataset.

## 5. Tracking

`app/spatial-events.ts:299-429` có greedy IoU tracker dành riêng cho intrusion zone:

- track ID tăng dần trong một camera run.
- greedy association theo IoU.
- TTL, inside observations và dwell time.
- reset khi camera reset/zone off/quality fail.

Nó không được dùng cho posture, phone, weapon hay behavior. Không có ByteTrack/SORT/DeepSORT/Kalman/appearance embeddings/global track IDs. Event store hiểu `attributes.track_id` nếu caller có gửi, nhưng `saveAlert` hiện không gửi track ID cho AI alerts.

## 6. Temporal/spatial confirmation, debounce và dedup

- Camera quality: 2.5s confirmation; compromised frame không được đưa vào behavior inference.
- Crowd: 4s.
- Sitting-phone: 1.5s.
- Weapon/danger: 0.5-1.8s + two-scan spatial confirmation.
- Incident reminder: 60s; clear after 2s safe.
- SQLite event dedup: mặc định 10s theo camera/object/zone, ưu tiên track ID nếu có.
- Telegram route có per-process rate limit 20/minute. Trên serverless/multi-instance đây không phải global limiter.

Các timer chủ yếu là global-scene state, không phải per-person track state.

## 7. Evidence, alert, event/search

### 7.1 Evidence

`app/page.tsx:461-563`:

- Capture từ offscreen AI frame, vẽ bbox, resize tối đa 480px, JPEG quality 0.72.
- Lưu tối đa 50 alert metadata trong localStorage; chỉ 12 ảnh mới nhất, fallback còn 3 khi quota đầy.
- Không lưu raw unannotated frame, full-resolution image, pre/post event video clip, frame sequence, prediction JSON hay model version.
- Cross-origin tainted canvas fail-soft, ảnh có thể undefined.

### 7.2 Event ingest/search

- Alert được POST `/api/video-events/ingest` với label, level, confidence **0**, snapshot và metadata tối thiểu.
- SQLite schema hỗ trợ primitive `attributes`, snapshot data URL, source/source_event_id additive migrations.
- Search có auth, parsing tiếng Việt, dedup, legacy localStorage import.
- Default DB là process-local `data/video-events.db`. Đây không đảm bảo durable trên Vercel serverless qua cold start/instance. Search/feedback production persistence cần external durable storage hoặc desktop-local ownership rõ ràng.

### 7.3 Telegram

Danger alerts gọi `/api/alerts/notify`; có auth, size cap, timeout và rate limit. Không có feedback callback từ Telegram.

### 7.4 Feedback gap

Không có Correct/Wrong/Unsure, reason codes, reviewer, reviewed_at, export queue hay protection chống đưa sample chưa review vào training.

## 8. Video sources và performance

### 8.1 Imou Cloud

- OpenAPI bind/getLiveStreamInfo lấy HLS proxy-mode streamId 1.
- Server media route proxy playlist/segments, rewrite playlist URLs.
- Browser hls.js giữ 2 live segments, max buffer 8s/back buffer 10s, watchdog drift 6s.
- Imou Cloud relay segment size/jitter là latency floor; giảm buffer trước đây gây freeze/choppy và đã rollback.
- Không đo resolution, bitrate, compression artifacts, decoded/dropped frames hay end-to-end latency tự động.

### 8.2 RTSP direct (Electron)

- FFmpeg TCP, `nobuffer`, `low_delay`, timeout.
- H264 `-c:v copy`; H265 transcode libx264 ultrafast/zerolatency.
- fMP4 pipe -> Electron renderer MediaSource.
- Comment kỳ vọng khoảng 1s khi camera GOP 1s, nhưng chưa benchmark trên camera Imou thật.
- `sessions` map hỗ trợ nhiều process, nhưng dashboard production chỉ có một active video/inference loop; chưa có UI/inference 2/4 camera đồng thời.

### 8.3 AI/video contention

- Visible video được compositor vẽ riêng; boxes ở canvas overlay.
- CPU inference proxy worker nhằm tránh starve HLS buffer.
- Không có `getVideoPlaybackQuality`, dropped frame counters, CPU/GPU/RAM/browser memory telemetry, per-model latency histograms hay 1/2/4-camera benchmarks.

## 9. Test coverage

Có unit/integration tests cho:

- geometry, phone-person association, heuristic posture regression cases;
- spatial/temporal confirmation helpers;
- camera quality sampling;
- intrusion tracker;
- event store/search/legacy import;
- Telegram caption/config;
- desktop MP4 parsing và Electron store selftest.

Thiếu:

- dataset evaluation tests;
- real image/video inference golden tests;
- real weapon model test (binary thiếu);
- model hash/inventory validation in CI;
- precision/recall/F1/mAP/confusion matrix;
- false positives/hour, false negatives;
- browser runtime performance test;
- real Imou vs RTSP quality benchmark;
- multi-camera performance tests;
- pose/tracking/behavior tests (components chưa có).

Audit read-only checks đã chạy: relevant tests pass, full `test:web` 99/99 pass, Electron TypeScript clean/selftest 10/10 pass. Đây là software correctness evidence, không phải recognition accuracy evidence.

## 10. Baseline metrics status

| Metric | Baseline |
|---|---|
| person precision/recall/F1/mAP | NOT MEASURED |
| phone precision/recall/F1/mAP | NOT MEASURED |
| posture per-class F1/confusion matrix | NOT MEASURED |
| weapon per-class metrics | NOT TESTABLE (binary absent + no dataset) |
| behavior per-class metrics | NOT MEASURED |
| false alarms/hour | NOT MEASURED |
| false negatives | NOT MEASURED |
| production decoded FPS/dropped frames | NOT MEASURED |
| synthetic COCO CPU/WASM warmup | ~212ms, one zero tensor, audit machine only |

Không thể tạo báo cáo BEFORE/AFTER có accuracy trung thực trước khi thu và review test set thực tế từ camera.

## 11. P0 blockers trước khi training/deployment model mới

1. Không có camera-specific dataset/ground truth.
2. Weapon và phoneFallback assets thiếu.
3. Không có session/time-window split chống leakage.
4. Không có evaluation/calibration tooling.
5. Không có feedback/review queue/hard-example lifecycle.
6. Không có durable production dataset store rõ ràng cho web deployment.
7. Máy audit không có NVIDIA/CUDA; Python có nhưng chưa có PyTorch/Ultralytics/ONNX Runtime Python.
8. Không có pose binary đã benchmark/licensed/versioned.

## 12. Upgrade strategy bắt buộc

Giữ production COCO/heuristics hiện tại. Xây additive:

1. Dataset schema + capture/import/review/split/dedupe.
2. Baseline evaluator + threshold sweep + condition slices.
3. Feedback/hard-example queue; sample chưa review không vào train.
4. Versioned model manifest + shadow mode.
5. Pose candidate ở shadow mode; `UNKNOWN` khi keypoint thiếu.
6. General person tracker + per-track temporal posture.
7. Phone-use/behavior fusion theo track.
8. Chỉ promote khi independent test set cho thấy metrics và false alarms/hour tốt hơn baseline, performance còn chấp nhận được.

## 13. Audit verdict

- Current object detector path: **PARTIAL** — COCO binary/run path có thật, chưa benchmark accuracy.
- Posture: **PARTIAL** — heuristic có production integration/tests, không phải pose estimation và không có unknown/benchmark.
- Phone use: **PARTIAL** — phone-person geometry/timer có thật, chưa chứng minh actual use.
- Weapon/action: **FAIL/NOT DEPLOYABLE FROM REPO** — code + mock/unit logic có, binary production thiếu.
- Tracking: **PARTIAL** — intrusion-only IoU tracker; thiếu general behavior tracking.
- Dataset/evaluation/training: **FAIL** — chưa có.
- Evidence/search/alerts: **PARTIAL** — production call chain có thật, nhưng evidence không đủ cho ML lifecycle và web persistence không durable.
- Real hardware recognition benchmark: **NOT TESTABLE** tại thời điểm audit vì chưa có labeled camera dataset/RTSP credentials.

Audit hoàn thành trước mọi production code change trong nhiệm vụ nâng cấp này.

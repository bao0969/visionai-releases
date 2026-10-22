# Trạng thái đo lường — cập nhật kiểm toán nhận diện 03/10/2026

Tài liệu này trả lời đúng một câu hỏi: **hiện tại chúng ta biết gì về độ chính xác,
và biết nhờ bằng chứng nào.** Nó được cập nhật cùng lúc với code, không phải sau.

## Tóm tắt

**Chưa có số đo độ chính xác nào trên camera thật.** Không có precision, recall,
false-alarm/giờ hay độ trễ phát hiện nào trong repo này được đo trên footage
camera. Mọi con số hiện có là metric của detector trên ảnh stock, hoặc đã bị thu
hồi.

## Những gì đã đo, và giá trị của nó

| Phạm vi | Trạng thái | Ghi chú |
| --- | --- | --- |
| Kiểm thử software (TS + Python) | Có | 928 test web và 100 test Python (2 subtest) ngày 03/10/2026. Đây là kiểm thử logic, **không phải** đo độ chính xác camera. |
| E2E production-style cô lập | Có | 9 check: login page, redirect bảo vệ, sai/đúng mật khẩu, session, stability mode, dashboard, diagnostics, logout. Đây vẫn **không phải** benchmark camera thật. |
| Camera Imou production | Một phần | 28/09: chạy web trực tiếp hơn 1 giờ trên `7e87dcf`, tab hiện, 15.398 khung mới/chấm, 613 lượt kiểm tra khung đứng hình, 478 không dùng được, 21 reset `STREAM_STALLED` và 15 lần `PLAYBACK_SUSPENDED` khi làm mới HLS. P95 suy luận 116 ms ở cửa sổ cuối. Một người đứng bị bàn che chân vẫn bị gắn `sitting`. Sau đó bản `6f54a36` chạy trực tiếp khoảng 6 phút: 1.972 khung mới/chấm, 0 lượt đứng hình, 30 không dùng được và một reset khi HLS làm mới URL định kỳ. Nhánh xử lý các lần đứng hình ngắn liên tiếp chưa phát sinh trong phiên ngắn này. Không có nhãn ground truth hoặc benchmark accuracy CCTV. Xem `PROJECT_STATUS.md`. |
| Parity decode TS ↔ Python | Có | `tests/fixtures/coco-decode-parity.json` sinh từ `app/vision.ts`; cả hai phía đều assert vào nó. |
| Knife detector trên ảnh stock | Có, nhưng hạn chế | `reports/knife-model-benchmark.md`: P 0.668 / R 0.596 / mAP50 0.625 trên 162 ảnh held-out **stock photography**, 0 footage CCTV. |
| Knife detector trên dao cầm tay (ngoài miền huấn luyện) | Có — **kết quả xấu** | OD-WeaponDetection: Sohas (khung kiểu camera giám sát) tìm được 1/42 ảnh test và 3/127 ảnh train có dao ở ngưỡng 0.45; Knife_detection (ảnh chụp) 8,2%. Cắt vùng quanh người, lớp `knife` của COCO và đổi ngưỡng đều không giúp. Cần huấn luyện lại (đang tạm dừng). `reports/recognition-audit-20261003.md`. |
| Benchmark knife "synthetic" | **Đã thu hồi** | 35/39 ảnh `final_test` trùng dữ liệu huấn luyện. Xem phần "Báo cáo lịch sử" bên dưới. Không được trích dẫn. |
| Hành vi (sitting_phone, crowd, intrusion, knife_holder) | **Chưa đo** | Công cụ đã có (`lib/replay` + `scripts/replay-benchmark.ts`); thiếu dữ liệu có ground truth. |
| Điện thoại cầm tay (COCO lớp 67) | Có, ngoài miền văn phòng | Sohas: recall 79% (test) ở ngưỡng 0.22 nhưng ví/thẻ/súng cầm tay cũng tạo hộp điện thoại; ngưỡng giữ 0.22 vì điện thoại nhỏ mất recall nhanh nhất khi nâng ngưỡng. |
| Tư thế trên ảnh ngang tầm mắt (POLAR) | Có, **không phải CCTV** | Test 6.740 người, qua đúng detector/crop/hàm production: chỉ hộp → pose rồi hộp: ngồi được nhận 64,6% → 77,9%; đứng bị đọc thành ngồi 20,9% → 9,0%; chính xác trên phần quyết định 78,6% → 91,0%. Camera đặt cao chưa đo. |
| Camera giám sát Imou so với webcam USB | Có, **kết quả xấu** | 22/10/2026: model dao S3 bắt 2/91 và 8/76 khung văn phòng có dao ở ngưỡng 0,35; người đứng bị che chân đọc thành ngồi; người phía sau bị gộp mất (đã sửa một phần). Tổng hợp điểm yếu và nguyên nhân: [`diem-yeu-camera-giam-sat.md`](./diem-yeu-camera-giam-sat.md). |
| Tư thế trên camera thật | **Chưa đo** | Confusion matrix đã có trong report của replay, nhưng cần nhãn tư thế từng khung hình. |
| ROI crop (app/roi.ts) | Có, cho dao — **không giúp** | Chạy knife-v1 trên vùng thân trên quanh người (Sohas): 0–2/127 dao train, 1–2/42 dao test. Không nối vào production. Với điện thoại chưa đo. |
| Pose keypoint | **Đang dùng cho tư thế, chưa đo CCTV** | MediaPipe Full (`app/pose-assets.ts`, hash kiểm bởi `pnpm run models:verify`) chạy mặc định; verdict mới thay cho hộp qua `lib/ai/posture-fusion.ts`. Tắt bằng `NEXT_PUBLIC_VISIONAI_POSE_POSTURE=off`. Xem [`pose-shadow-mode.md`](./pose-shadow-mode.md). |
| Lens distortion / camera profile | **Chưa calibrate** | `lib/ai/camera-profile.ts` chỉ áp ngưỡng riêng khi có bằng chứng calibration. |

So sánh pose shadow theo track đếm đồng thuận, bất đồng hai hướng, lúc pose cho
nhãn mà heuristic là `unknown`, và độ trễ. Đây là **mức đồng thuận**, không phải
accuracy/precision/recall. Kết quả cũ, sai phiên camera hoặc vượt timeout bị bỏ;
không có ground truth nào được suy ra từ hai bộ dự đoán. Xem
[`pose-shadow-mode.md`](./pose-shadow-mode.md) để biết cách thu dữ liệu cần thiết.

## Dữ liệu còn thiếu, chính xác là gì

Để có được một con số có thể dùng cho quyết định deploy, cần footage từ camera sẽ
chạy thật, kèm ground truth độc lập. Chia theo **buổi quay / video** trước khi
tuning bất cứ thứ gì — chia theo frame là cách tự tạo ra leakage.

1. **Cảnh bình thường dài** — ít nhất 4–6 giờ, không có hành vi cần cảnh báo.
   Đây là mẫu số của false-alarm/giờ camera, và là thứ thiếu nhất. Không có nó thì
   "precision 0.9" không nói được người vận hành bị ngắt quãng bao nhiêu lần mỗi
   giờ.
2. **Người ngồi và đứng, gần và xa** — bao gồm trường hợp bàn/màn hình che phần
   thân dưới, là trường hợp heuristic tỉ lệ khung bao sai nhiều nhất.
3. **Ngồi cầm điện thoại, có mốc thời gian bắt đầu/kết thúc** — cần khoảng thời
   gian, không phải ảnh rời: luật xác nhận là theo thời gian.
4. **Che khuất ngắn và người đi cắt nhau** — để đo ID switch và posture flip với
   `truthTrackId` / `truthPosture` trong manifest replay.
5. **Nhiều người cùng khung** — để kiểm tra hai người đủ điều kiện tạo hai sự
   kiện, không phải một.
6. **Ngày và đêm, ngược sáng** — các bucket `lighting` trong báo cáo đang rỗng.
7. **Vật gây nhầm cho dao** — chai nước, bút, thước, điện thoại cầm dọc, dao trên
   bàn không ai cầm (đây là `visible_only`, không phải `held_candidate`).
8. **Dữ liệu được phép dùng** — mỗi nguồn cần `provenance.license`; evaluator từ
   chối record không có.

Số lượng tối thiểu đề xuất, để một tỉ lệ có khoảng tin cậy đọc được: ≥ 30 sự kiện
thật cho mỗi hành vi, ≥ 6 buổi quay khác nhau, và cảnh bình thường tính theo giờ
chứ không theo số frame.

## Công cụ đã có để thu và đo

```bash
# 1. Cắt frame ứng viên từ clip, giữ nguyên file gốc.
python training/ingest_cctv.py --inputs clips/*.mp4 \
  --out datasets/golden-cctv/candidates.jsonl \
  --session-id office-20260913 --camera-id cam1 --sample-interval-sec 2.0

# 2. Gán nhãn (ground truth), không phải dự đoán.
python training/annotate_cctv.py --candidates datasets/golden-cctv/candidates.jsonl \
  --out datasets/golden-cctv/manifest.jsonl --reviewer <tên>

# 3. Chạy detector offline, xuất cả record cho evaluator và detections cho replay.
python training/offline_coco_adapter.py --manifest datasets/golden-cctv/manifest.jsonl \
  --out reports/manifest-with-predictions.jsonl --detections-out reports/detections.jsonl

# 4a. Metric detector.
python training/evaluate_golden_cctv.py --manifest reports/manifest-with-predictions.jsonl \
  --split final_test --model public/models/knife/model.onnx \
  --training-corpus datasets/yolo-knife/images

# 4b. Metric hành vi, chạy qua đúng lõi quyết định của production.
pnpm run benchmark:replay -- --detections reports/detections.jsonl \
  --truth datasets/golden-cctv/events.json --out reports/replay-benchmark.json
```

`events.json` cho bước 4b có dạng:

```json
{
  "annotatedBehaviors": ["sitting_phone", "crowd"],
  "events": [
    { "videoId": "cam1-20260913-01", "behavior": "sitting_phone", "startMs": 124000, "endMs": 141000 }
  ],
  "caveats": ["Một buổi quay, một camera; chưa đủ để kết luận tổng thể."]
}
```

## Điều kiện để promotion

Một cấu hình hoặc model mới chỉ được đưa vào production khi **tất cả** các điều
sau đúng, theo tiêu chí chốt trước khi mở test:

1. `evaluate_golden_cctv.py` trả `BENCHMARKED` và `promotable: true` trên
   `validation`, rồi lặp lại trên `final_test` với **một** threshold đã khóa.
2. `replay-benchmark` trả `BENCHMARKED`, `evidenceReady: true`, có thời gian/mã
   lần quét worker thực đo cho dao, và false-alarm/giờ camera trên cảnh bình
   thường cùng missed-event rate đạt ngưỡng đã định trước. Công cụ chỉ phát lại
   decision core nên luôn trả `promotable: false`, `promotionStatus: NOT_EVALUATED`;
   quyết định promotion cần đủ các bằng chứng còn lại trong danh sách này.
3. Không có `LEAKED` ở bất kỳ split nào — kể cả near-duplicate và trùng
   video/session, không chỉ trùng byte.
4. Có model SHA-256 và corpus manifest hash trong báo cáo.
5. Có feature flag và đường rollback. Chưa đủ bằng chứng thì ứng viên ở shadow
   mode, không phải ở production.

## Báo cáo lịch sử — không dùng làm bằng chứng hiện tại

Các tệp dưới đây mô tả trạng thái trước 13/09/2026. Giữ lại để tra cứu lịch sử;
số liệu trong đó **không** phản ánh code hiện tại và một số đã bị thu hồi.

- `reports/knife-synthetic-*-evaluation.json`, `reports/knife-synthetic-*-errors.jsonl`
  — **đã thu hồi**: 35/39 ảnh `final_test` trùng dữ liệu huấn luyện.
- `reports/behavior-accuracy-audit-20260904.md`,
  `reports/behavior-accuracy-milestone-20260904.md` — mô tả lỗi timer scene-global
  và posture không smoothing. Cả hai đã được sửa; phần mô tả lỗi vẫn đúng về lịch
  sử, phần mô tả code thì không còn.
- `reports/security-behavior-callpath-audit.md` — vẫn đúng về việc weapon model 9
  lớp không tồn tại.
- `reports/current-production-pipeline.md`, `reports/before-after.md`,
  `reports/model-evaluation.md` — mô tả pipeline trước khi lõi quyết định được tách
  ra khỏi React (`lib/ai/decision-engine.ts`).
- `docs/ai-recognition-audit.md`, `docs/ai-recognition-upgrade-report.md`,
  `docs/VISIONAI-CHECKPOINT.md` — ảnh chụp trạng thái cũ.
- `docs/pose-model-candidates.md` — danh sách ứng viên pose; khung shadow mode để
  đánh giá chúng nằm ở `lib/ai/pose-shadow.ts`.

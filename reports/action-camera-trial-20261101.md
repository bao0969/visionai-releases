# Bản thử nhận diện đánh nhau / té ngã — 01/11/2026

Theo yêu cầu chủ dự án: train lại các hành động còn thử nghiệm và đưa vào bản
chính để thử camera. **Phát hành dạng thử trên màn hình; không đủ điều kiện làm
cảnh báo tự động.** Model mới nhạy hơn ở ngưỡng validation, nhưng báo nhầm đánh
nhau tăng rõ trên dữ liệu khác nguồn. Không có số đo camera của chủ dự án.

## Thay đổi

- Train lại bộ phân loại khung xương MediaPipe Full, thêm 100 clip CAUCAFall.
  Mô hình gradient boosting được chọn trên validation giữa logistic regression
  và gradient boosting. Chỉ train trên split `train`; validation chọn model/ngưỡng.
- Lấy khung xương ở 3 Hz, sau đó lấy mẫu theo cadence browser (0,33–0,6 giây mục tiêu,
  bị lượng tử hóa theo mẫu 3 Hz). Ba lượt lấy mẫu và ảnh gương cho augmentation.
- Sửa nhập CAUCAFall: đọc FPS thật của video, ghi `first_fall_s = first_fall_frame / fps`.
  Trước đây importer chỉ ghi số frame trong khi trainer đọc giây, nên có thể
  gắn nhãn ngã cho cả đoạn trước khi ngã. Thêm test chặn lỗi này và từ chối thiếu nhãn/FPS.
- Bật sẵn bản thử trong mã nguồn; công tắc **Bật thử** áp dụng cho lượt camera.
  Panel ngay dưới điều khiển camera hiển thị điểm đánh nhau/té ngã, mã người,
  số lần và ba lần gần nhất. Có thể tắt bằng công tắc hoặc cờ build `off`.
- Không thêm `BehaviorKind`, ghi lịch sử hay Telegram cho bản thử. Kết quả trực
  tiếp hết hạn sau 2 giây, biến mất khi camera dừng/mất hình. Reset track không
  gộp sự kiện của camera/track cũ vào camera/track mới.

## Dữ liệu thực sự dùng được

1.886 clip trong các manifest: SPHAR 1.628, GMDCSA-24 158, CAUCAFall 100.
Trích xuất được 1.848 clip; 37 không đọc được và 1 có thời gian lỗi. Trong số
đó 970 clip không có cửa sổ đủ khung xương để chấm. Còn lại:

| Phạm vi | Clip |
|---|---:|
| Train | 391 |
| Validation | 114 |
| Test giữ riêng | 97 |
| Benchmark ngoài nguồn, không train | 276 |

Chia theo nhóm quay/người, leakage check `PASSED`. CAUCAFall giữ nguyên nhóm
6 người train / 2 validation / 2 test. Chỉ 9 clip đánh nhau có thể chấm trong
validation và 9 trong test; những con số nhỏ này không chứng minh độ tin cậy.
Model được ship chỉ fit trên 391 clip train. Phép đo OOF phụ trong JSON refit
riêng theo 5 nhóm trên cả 602 clip train/val/test; nó không ghi đè model được ship.
Các lớp bình thường là dữ liệu phân biệt/hard negative; panel chỉ phát biểu hai
lớp thử nghiệm đánh nhau và té ngã. Không công bố chạy bộ/đấm/tát là tính năng mới.

Nguồn được tải lại vì máy hiện tại chỉ còn model/báo cáo của lần trước:

- SPHAR `6f2be47ef810865c1a15595d976e15169a0df4a1`, lọc UT-Interaction,
  VIRAT, MEVA để train; BIT-Interaction/CASIA chỉ benchmark.
- GMDCSA-24 `5abac7693229900cf80f722e878fbb119211fc1c`, MIT.
- CAUCAFall v4, DOI `10.17632/7w7fccy7ky.4`, CC BY 4.0: tải 20.199 video/nhãn
  (135.806.036 byte), kiểm SHA-256 do Mendeley công bố; bỏ qua ảnh PNG không cần
  cho pipeline video. Attribution nằm cạnh model.

## So sánh cùng đầu vào

Hai model chấm **cùng khung xương 3 Hz mới**, cùng phép lấy mẫu browser; mỗi
model giữ ngưỡng riêng đã chọn trên validation. Bản cũ: đánh nhau 0,95 / ngã 0,85.
Bản mới: đánh nhau **0,05** / ngã **0,75**. Không chỉnh ngưỡng theo test/benchmark.

| Phép đo trên test | Cũ | Mới |
|---|---:|---:|
| Đánh nhau bắt được | 7/9 | 8/9 |
| Báo nhầm đánh nhau trên clip khác | 0/88 | 1/88 |
| Té ngã bắt được | 12/23 | 16/23 |
| Báo nhầm té ngã trên clip khác | 4/74 | 5/74 |
| AUROC đánh nhau | 0,9987 | 0,9924 |
| AUROC té ngã | 0,9277 | 0,9506 |

**Ngoài nguồn (BIT-Interaction, các clip có thể chấm):**

| Phép đo đánh nhau | Cũ | Mới |
|---|---:|---:|
| Bắt được | 12/97 | 34/97 |
| Báo nhầm trên clip khác | 5/175 | 37/175 |
| Cúi người bị gọi là đánh nhau | 4/25 | 12/25 |
| AUROC | 0,6688 | 0,6234 |

Ngưỡng mới nhạy hơn đánh đổi báo nhầm, không chứng minh model tốt hơn tổng thể.
Vì vậy bản này chỉ dùng thử tại panel. CASIA chỉ còn 4 clip có cửa sổ chấm được
(1 ngã), không đủ để rút kết luận. Các tỉ lệ trên chỉ tính clip có thể chấm;
clip không có khung xương không được tính thành phát hiện đúng. Không phải độ
chính xác trên camera thật, không phải báo nhầm/giờ.

## Model và bằng chứng

- `public/models/action-shadow/model.json`: 2.140.860 byte,
  SHA-256 `eb1787e5e468d7fa7329f4b48fb53a283b5e9e38e96ae5bfff109b20fd61befb`.
- Sai khác bản xuất JSON so với scikit-learn tối đa `4.44e-16` trên cửa sổ test.
  Fixture test mới giữ TypeScript features/Python trong `1e-9`, probabilities trong `1e-6`.
- Báo cáo gốc: `action-camera-trial-20261101/pose-action-evaluation.json`;
  so sánh: `baseline-comparison.json`; điểm clip: `clip-scores.jsonl`.
- Có receipts chia tập/trích xuất và môi trường Python trong cùng thư mục.

Hướng dẫn sử dụng: `docs/action-camera-trial.md`. Kiểm tra phát hành và trình
duyệt được ghi trong `action-camera-trial-20261101/verification.json`.

Kiểm tra local: 1.308 web tests, 403 Python tests/82 subtests, TypeScript,
ESLint, Ruff phần Python sửa, Next/Vinext production builds, 9 HTTP smoke checks,
model integrity và TS/Python parity đều qua. Chromium dùng clip giữ riêng làm
webcam giả đã hiện **Nghi đánh nhau** (`sphar.utint_37_7_punch`) và **Nghi té ngã**
(`gmdcsa24.s4.fall.01`), không có page error; Stop xóa điểm trực tiếp, tắt thử
không tải lại model, bố cục 1440 và 390 px không tràn ngang. Clip ngã được chọn
vì điểm offline test cao nhất để demo: đây là kiểm tra luồng chạy, không phải
benchmark độ chính xác độc lập. Chưa thử camera vật lý/iPhone/văn phòng.

## Tái lập sau khi nhập dữ liệu

Dùng Python 3.11 venv riêng, không kế thừa TensorFlow toàn máy; cài
`training/requirements-pose-action.txt`. Chạy các importer `ingest_sphar`,
`ingest_gmdcsa24`, `ingest_caucafall`, rồi:

```powershell
python -m training.extract_clip_poses --manifest behavior-dataset/manifests/sphar.jsonl --manifest behavior-dataset/manifests/gmdcsa24.jsonl --manifest behavior-dataset/manifests/caucafall.jsonl --out datasets/prepared/pose-actions/poses-3hz --fps 3 --workers 4
python -m training.train_pose_action --manifest behavior-dataset/manifests/sphar.jsonl --manifest behavior-dataset/manifests/gmdcsa24.jsonl --manifest behavior-dataset/manifests/caucafall.jsonl --poses datasets/prepared/pose-actions/poses-3hz --out reports/action-camera-trial-20261101 --cadence browser --draws 3 --export reports/action-camera-trial-20261101/candidate-model.json --fixture work/action-fixture-new.json
```

Không chép model vào runtime nếu chưa kiểm so sánh, fixture và hash. Dữ liệu raw,
checkpoint và candidate tạm không vào Git. File được ship là bản JSON đã kiểm.

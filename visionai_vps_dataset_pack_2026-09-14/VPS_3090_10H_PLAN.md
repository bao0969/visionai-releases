# Kế hoạch 10 giờ RTX 3090 24GB

## Trước khi tính giờ GPU (nếu có thể)
- Clone repo và tải core datasets trước.
- Giải nén, checksum, exact-dedup.
- Chọn subset; không tải CAP full 288 GB hoặc OTW 48 GB trong phiên đầu.
- Giữ một test set độc lập, tuyệt đối không đưa vào teacher/training.

## 0:00–1:00 — môi trường + sanity
- Ubuntu 22.04, driver/CUDA hoạt động.
- `nvidia-smi`, PyTorch CUDA test.
- Cài `training/requirements-locateanything.txt`.
- LocateAnything dry-run trên 10–20 samples.

## 1:00–3:00 — teacher proposals
Ưu tiên FPI/SPHAR/weapon/fire-smoke. 3B chỉ localize:
- person
- cell phone
- knife
- handgun
- fire
- smoke
- sitting/standing

Không dùng single-frame teacher làm ground truth cho fight/fall.

## 3:00–4:00 — review/normalize
- Giữ official annotations làm nguồn chính.
- Teacher chỉ bổ sung candidate/hard-negative.
- Xóa duplicate/leak.
- Split theo original clip/session.

## 4:00–7:30 — train student
Ưu tiên một small safety detector: `knife`, `gun`, `fire`, `smoke`.
Sau đó nếu còn thời gian train phone/fall/violence task riêng.

## 7:30–9:00 — validation + threshold
- PR/F1/per-class recall.
- Xem false positives, đặc biệt handled objects / bright lights / phones.
- Không tune trên final test.

## 9:00–10:00 — export/deploy artifact
- Export ONNX.
- Hash model.
- Lưu metrics/config/split manifest.
- Sync về máy local/storage trước khi tắt VPS.
- Test ONNX onnxruntime; production GTX1650 benchmark làm sau ở máy thật.

## Mục tiêu thành công của vòng đầu
Không phải “model hoàn hảo”; mục tiêu là có ít nhất 1 student ONNX thật, benchmark sạch, dataset manifest rõ, và biết class nào đáng đầu tư vòng 2.

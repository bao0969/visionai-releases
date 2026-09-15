# VisionAI VPS Dataset Pack — 2026-09-14

Đây là **bootstrap/training pack**, không phải một file ZIP chứa hàng chục/hàng trăm GB raw dataset.

Lý do: nhiều dataset quá lớn (OTW 48 GB, CAP 288+ GB) và một số license không cho phép mình gom rồi phát lại raw media. Pack này chứa registry đã rà soát, policy license, downloader, duplicate checker, candidate builder và lệnh chạy LocateAnything-3B. Khi bung ZIP trên VPS, script tải dữ liệu **trực tiếp từ upstream** vào `datasets/external/vps-pack/`.

## Cách dùng nhanh trên RTX 3090 24GB / Ubuntu 22.04

```bash
# 1) clone project VisionAI trước (private repo)
git clone <YOUR_PRIVATE_REPO_URL> du-an
cd du-an

# 2) bung ZIP này vào root repo
unzip visionai_vps_dataset_pack_2026-09-14.zip

# 3) setup công cụ tải + xử lý
bash visionai_vps_dataset_pack_2026-09-14/scripts/bootstrap_ubuntu.sh

# 4) tải CORE data (không lấy non-commercial/research-only)
python visionai_vps_dataset_pack_2026-09-14/scripts/download_datasets.py \
  --preset core \
  --root datasets/external/vps-pack \
  --extract

# 5) kiểm tra exact duplicates trước khi split/train
python visionai_vps_dataset_pack_2026-09-14/scripts/verify_duplicates.py \
  datasets/external/vps-pack \
  --out datasets/external/vps-pack/duplicate_report.json

# 6) tạo teacher candidates. Ví dụ SPHAR:
python visionai_vps_dataset_pack_2026-09-14/scripts/stage_candidates.py \
  --registry visionai_vps_dataset_pack_2026-09-14/source_registry.json \
  --source sphar-permissive \
  --input-root datasets/external/vps-pack/sphar-permissive \
  --out datasets/teacher-proposals/sphar-candidates.jsonl \
  --sample-interval-sec 1.0 \
  --max-samples-per-video 12

# 7) dry-run LocateAnything trước
python training/locateanything_teacher.py \
  --candidates datasets/teacher-proposals/sphar-candidates.jsonl \
  --out datasets/teacher-proposals/sphar-locateanything.jsonl \
  --preset visionai \
  --dry-run

# 8) chạy teacher thật: xem scripts/run_teacher_examples.sh
```

## Nên train gì trong phiên VPS đầu tiên?

Đừng cố nhét mọi hành vi vào một model. Tách thành:
- **object/safety detector nhỏ**: knife, gun, fire, smoke;
- **phone behavior**: phone + using/talking/texting phone;
- **posture/fall temporal**: standing, sitting, falling, fallen;
- **violence temporal**: hitting, kicking, fight.

`intrusion`, `crowd`, `camera_quality` nên giữ dưới dạng rule/track logic, không cần biến thành class YOLO.

## Preset downloader

- `core`: FPI-Det, CAP-val, SPHAR permissive subset, OD-WeaponDetection, D-Fire, GMDCSA24.
- `extended`: thêm Human Activity v3 (manual Roboflow page) và synthetic supplement.
- `large`: thêm OTW 48 GB (phải có `--include-large`).
- `research`: chỉ khi có `--allow-noncommercial`; gồm US real-CCTV weapons và các nguồn research/manual.
- `all`: tổng hợp mọi tier nhưng vẫn giữ hard gate cho non-commercial / huge.

## Điều quan trọng nhất

**LocateAnything-3B không phải ground truth.** Nó chỉ đề xuất box/object. Các hành vi temporal như fight/fall/shoplifting phải lấy label từ dataset chính thức hoặc human review, rồi train trên chuỗi frame/track. Đừng lấy teacher proposal làm golden test set.

Sau khi train xong student model, benchmark trên split độc lập rồi export ONNX cho GTX 1650. Không cần giữ VPS để inference 24/7.

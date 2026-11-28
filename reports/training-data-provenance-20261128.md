# Bằng chứng nguồn dữ liệu huấn luyện, 28/11/2026

Câu hỏi của chủ dự án: rà soát dữ liệu ảnh, nhãn và video. Cần chứng minh
những nguồn đó đã được dùng để huấn luyện AI nhận dạng, trong khi dữ liệu trên
máy DP-IT đã bị xoá và không khôi phục được.

Bằng chứng máy đọc được nằm trong `training-data-provenance-20261128/`. Có thể
chạy lại bằng `python -m training.provenance_audit inventory` và `... rehash`
(xem docstring trong `training/provenance_audit.py`).

## Trả lời ngắn

1. **Có thể chứng minh mà không cần ổ cứng DP-IT.** Bằng chứng là một chuỗi mắt
   xích, phần lớn đang nằm trên GitHub chứ không nằm trên DP-IT:
   - Nguồn công khai có thể tải lại.
   - Danh sách SHA-256 của từng file đã được lưu trong Git.
   - File chia train/val/test và biên nhận đánh giá.
   - File model, gồm hash và metadata do Ultralytics tự nhúng.
   - Commit và lần chạy CI trên GitHub, có thời gian do máy chủ ghi.
2. **Không nên tuyên bố "đã dùng toàn bộ dữ liệu".** Hồ sơ của chính dự án ghi
   rõ nhiều nguồn chỉ dùng để đánh giá, bị loại sau khi kiểm tra, hoặc tải về
   mà không dùng. Nếu tuyên bố "dùng toàn bộ", chính repo sẽ mâu thuẫn với lời
   tuyên bố. Bảng 2 ghi đúng vai trò của từng nguồn.
3. **Phần lớn model đang chạy không được huấn luyện trên DP-IT** (bảng 1).
   Model dao và bộ kiểm tra điện thoại được train trên máy "Uncle Bao" (ổ
   `E:\du-an-work`). Model ngã R3D, weapon và phone-FPI được train trên VPS
   RTX 3090. knife-v2 được train trên Kaggle, model hành động trên phiên cloud.
   DP-IT (CPU i5-1235U) chỉ chạy các thử nghiệm không được đưa vào sản phẩm:
   knife-v1, knife-v3, knife-cam v1/v2, public-knife 10/2026 và Wi-Fi HAR. Mất DP-IT vì vậy **không** làm
   mất bằng chứng của các model đang chạy.
4. **Dữ liệu tự quay không tải lại được.** Đó là ảnh camera Imou và bản ghi
   Wi-Fi CSI thô `site-2026-10-19`. Ảnh Imou ngày 05/10 (16 khung) chỉ dùng để
   đánh giá. Ngày 12/10 có 245 khung gắn nhãn tay; 91 khung trong đó đã dùng để
   train thử knife-cam v1/v2, không đưa vào sản phẩm. Bản sửa ngày 28/11: bản
   đầu của báo cáo ghi sai rằng ảnh Imou không dùng để train. Nguồn:
   `PROJECT_STATUS.md` mục 12/10, `docs/diem-yeu-camera-giam-sat.md`. Dữ liệu ở
   `C:\Users\DP-IT\Downloads\du-an-data\office-camera-2026-10-12\`, đã mất
   cùng DP-IT.

## Đã kiểm chứng trong phiên này (28/11/2026)

| Kiểm tra | Kết quả |
|---|---|
| SHA-256 của 6 model đang phục vụ so với hash khai báo trong repo | **6/6 khớp** (`inventory.json`) |
| Metadata nhúng trong `public/models/knife/model.onnx` | "YOLO11s trained on `E:\du-an-work\data\datasets\yolo-knife-reviewed-quarantine-v4-20261015\data.yaml`", export 2026-10-16 21:59, Ultralytics 8.4.92 |
| Metadata nhúng trong `public/models/phone-verifier/model.onnx` | "YOLO11n-cls trained on `C:\Users\Uncle Bao\...\work\data\phone-verifier-20261016b`", 2026-10-16 03:00 |
| Metadata nhúng trong `public/models/coco/model.onnx` | do Ultralytics train trên COCO (`/home/lq/...coco.yaml`), **không phải chủ dự án train** |
| GMDCSA-24 tải lại từ GitHub của tác giả, commit `d3edb5d`, so với danh sách hash ghi trên VPS ngày 15/09 | **170/170 file khớp từng byte** (`rehash-gmdcsa24.json`) |
| 160 video GMDCSA-24 trong file split R3D | **160/160** có trong danh sách hash (train 91, val 37, test 32) |
| Trọng số R3D v2 `best.pt` (332 MB) tải lại từ GitHub LFS | còn trên máy chủ, SHA-256 `689ec33a…` khớp pointer |
| Trọng số `weapon_v1`, `phone_fpi_v1` tải lại từ LFS | khớp. Checkpoint ghi đường dẫn data (`datasets/processed/weapon_yolo_v1/data.yaml`; `.../vps-pack/fpi-det/.../data.yaml`) và nhãn thời gian "VisionAI training 2026-09-15_14-17-23" |
| OD-WeaponDetection, FPI-Det tải lại từ link Google Drive trong danh sách nguồn | file nén khớp mã VPS; **63.129/63.129** và **45.759/45.759 file khớp** (`rehash-od-weapon-detection.json`, `rehash-fpi-det.json`). Tổng cộng 109.439/109.440 file của danh sách VPS khớp mã; file còn lại là `source-manifest.json` do dự án tạo. File nén GMDCSA v2.0 tải lại từ Zenodo (DOI 10.5281/zenodo.12921216) khớp SHA-256 VPS và MD5 Zenodo |
| SPHAR tải lại từ GitHub tác giả, so với danh sách VPS | **235/235 video khớp** (`rehash-sphar.json`); `source-manifest.json` là file do dự án tạo |
| CAP validation tải lại từ link Dropbox chính thức | file nén khớp mã VPS và MD5 tác giả; **145/145 file khớp** (`rehash-cap.json`) |
| CAUCAFall v4, Running Posture v1 tải lại từ Mendeley | **193/193 video khớp mã nhà phát hành**; đếm khung trong `frame-counts.json` |
| KTH (6 gói), AVA v2.2 (file nhãn) tải lại | kích thước khớp từng byte với `datasets/DATASET_STATUS.json`; AVA đếm lại đúng 422.807 nhãn |
| Checkpoint khởi tạo `yolo11s.pt`, `yolo11n-cls.pt` tải lại từ Ultralytics | **2/2 khớp** hash ghi trong kế hoạch train (`ultralytics-initial-checkpoints.json`) |
| GitHub Actions | 749 lần chạy, lần đầu 2026-09-14 02:41 UTC. Thời gian do máy chủ GitHub ghi, người dùng không sửa được |
| Lịch sử Git | 405 commit, commit đầu 2026-08-25 (`245eeee`) |

## Đã kiểm chứng trên máy "Uncle Bao" (28/11/2026, phiên Local)

Chạy chỉ đọc trên `E:\du-an-work` và `C:\Users\Uncle Bao\Documents\Codex\2026-10-15\https-github-com-bao0969-du-an\work`
(thư mục `Documents` của máy này trỏ sang `D:\VisionAI_Tu_o_C\02_Du_lieu_du_an\Documents`). Không sửa file dữ liệu gốc nào.
Kết quả máy đọc được và script nằm trong `training-data-provenance-20261128/local-verification-20261128/`.

| Kiểm tra | Kết quả |
|---|---|
| `split_manifest.json` tập dao v4 | SHA-256 `aaf8d3c76b968edf1b54835a03993d6bcc9c65f93878b3f84c82fa730903cd1d`, **khớp**. 8.095 bản ghi |
| `data.yaml` tập dao v4 | `3314e9af8d62e1d1b4e0ba034a871fa71d16403fde94a28559a34f3ec6b0b00d`, **khớp** |
| `PLAN.json` tập dao v4 | `eaa35cd13fc0dc3b81aeea829c1377847365a03899e61f87ee6f2805e4aa92c3`, khớp `metadata_plan_sha256` ghi trong kế hoạch train |
| Ảnh tập dao v4 | **8.095/8.095 ảnh có trên ổ, khớp SHA-256 từng file** với manifest. Không thiếu ảnh nào, không sai mã |
| Nhãn tập dao v4 | **8.095/8.095 file nhãn có trên ổ, khớp SHA-256**. Mọi dòng đúng dạng YOLO lớp 0. Đếm lại được 4.684 khung dao, bằng số khai báo |
| Từng split | TRAIN 5.204 ảnh (2.996 có dao, 2.208 không, 3.924 khung); VAL 1.460 (263 / 1.197, 280 khung); TEST 1.431 (461 / 970, 480 khung). `train.txt`, `val.txt`, `test.txt` trùng đúng danh sách của manifest, không trùng lặp |
| Nguồn trong tập v4 | TRAIN: OD-WeaponDetection Sohas 3.104, Knife_detection 80, Open Images 1.127, COCO 893. VAL: Sohas 1.399, Open Images 61. TEST: Sohas 1.355, Open Images 76 |
| Biên nhận TEST v4 (`reports/knife-v4/test-receipt.json`) | 1.431 ảnh trong biên nhận trùng đúng 1.431 ảnh TEST của manifest. TP+FN = 480, bằng số khung đếm lại |
| Script train | `563deea6c2b08a0740803261892cc26f84532215e4a1ef3f9b7292cf3c358743`, **khớp**. Hai bản: `runs\claude-student-plan-20261016\trainer.py` (trò) và `runs\codex-compatible-training-plan-20261015\trainer.py` (thầy, kế hoạch `dc56c9db…`) |
| Trọng số dao v4 (trò) | `runs\claude-protocol-v4-20261016\student-512.onnx` = `8dc1f5edb28e448fa79f19870a6a8d77c2f7e88e207c8572857b906beab9a33e`, **khớp** |
| Trọng số dao S3 | `knife_v5\soups\S3-512.onnx` = `9ed7faf983838056b2d073a067f7e137496d5af0c6b345f4bb99d3e120462f03`, **khớp**. Bằng đúng `du-an\public\models\knife\model.onnx` đang phục vụ |
| Trọng số dao v4 (thầy) | `teacher-512.onnx` = `6eca8fe8…`, khớp biên nhận TEST |
| Plan A, Plan B | `best.pt` `4b03ea83…` / `e0a64c51…`; ONNX `aa97ab92…` / `eb18e2d7…`. **Khớp** mã ghi trong `val-a-receipt.json`, `val-b-receipt.json` |
| Tập Plan A/B `knife-v5-ab-20261016` | 5.266 ảnh và nhãn học, 1.460 ảnh và nhãn kiểm tra (đếm file trên ổ). `train.txt` khớp `c6a51adc…`. 5.266 = 5.204 − 46 ảnh âm bị cách ly + 108 bản sao ảnh âm khó. Không mở TEST |
| `phone-verifier-20261016b\manifest.json` | SHA-256 `30a3a3f3e0d7421519de165f759faf91246ac94f9e0ffd10f0b6fb6acc1605da`, **ghi lần đầu hôm nay**: chưa có bản ghi mã cũ nào để so. 13.149 dòng = 13.149 ảnh cắt trên ổ, không thiếu, không thừa. Học 11.947 (điện thoại 5.452, ví 1.711, tiền 988, thẻ 797, khác 2.999); kiểm tra 1.202 (khác 804, tiền 155, ví 135, điện thoại 85, thẻ 23). 9.913 ảnh cắt từ 4.880 ảnh nguồn có mã; 3.236 ảnh cắt từ 1.239 ảnh COCO có giấy phép thương mại |
| Trọng số bộ lọc điện thoại | `fit-v2\weights\best.onnx` = `b35f491463a67cfa…` = `du-an\public\models\phone-verifier\model.onnx`, **khớp** |

Số vòng train, đọc từ `args.yaml` (số đặt) và `results.csv` (số đã chạy) trong `…\work\runs\`:

| Mô hình | Số vòng | Khởi tạo | Dữ liệu |
|---|---|---|---|
| Dao v4 thầy (YOLO11m) `codex-compatible-m-init-20261015` | 12/12 | `yolo11m.pt` COCO gốc | tập v4 |
| Dao v4 trò (YOLO11s) `claude-student-s-distill-20261016` | 12/12 | `yolo11s.pt` COCO gốc, học từ thầy | tập v4 |
| Plan A `claude-knife-v5-a-20261016` | **15/15** | trò v4 | `knife-v5-ab`: học có giám sát với ảnh âm khó |
| Plan B `claude-knife-v5-b-20261016` | **15/15** | trò v4 | `knife-v5-ab`: như A, cộng chưng cất có mặt nạ từ thầy |
| S3 | không train | trung bình trọng số v4 và B | — |
| Bộ lọc điện thoại v1 `fit` | 30/30 | `yolo11n-cls.pt` | `phone-verifier-20261016` (không đưa vào sản phẩm) |
| Bộ lọc điện thoại v2 `fit-v2` (đang chạy) | **30/30** | `yolo11n-cls.pt` | `phone-verifier-20261016b` |

**Sửa so với bản trước:** slide cũ ghi "B bỏ 46 ảnh âm lỗi". Thực tế A và B dùng **cùng** tập `knife-v5-ab` (cùng `data.yaml` `d285d569…`), nên cả hai đều đã bỏ 46 ảnh. Hai bản chỉ khác ở chỗ B chưng cất từ mô hình thầy.

### Chỉ số đánh giá theo từng mô hình

Tính theo ảnh, IoU ≥ 0,5. Một ảnh dương được tính là tìm đúng nếu có ít nhất một khung dao khớp nhãn. "Báo nhầm" là ảnh âm có khung dao.

| Mô hình | VAL v4: 1.460 ảnh (263 có dao) | TEST v4: 1.431 ảnh (461 có dao), mở 1 lần | Ultralytics tự ghi trên VAL, vòng cuối | Nguồn |
|---|---|---|---|---|
| v4 thầy | ngưỡng 0,40: 208/263 = 79,1%; báo nhầm 20/1.197 = 1,67%; khung P 84,6% R 74,6% | 390/461 = 84,6%; báo nhầm 28/970 = 2,89%; video 167/188; khung P 80,7% R 82,5% | P 79,6% R 79,2% mAP50 81,0% mAP50-95 44,3% | `reports/knife-v4/val-receipt.json`, `test-receipt.json`, `results.csv` |
| v4 trò | ngưỡng 0,35: 230/263 = 87,5%; báo nhầm 18/1.197 = 1,50%; khung P 85,6% R 82,9% | 419/461 = 90,9%; báo nhầm 22/970 = 2,27%; video 180/188 = 95,7%; khung P 86,8% R 89,4% | P 85,8% R 81,7% mAP50 85,4% mAP50-95 47,9% | như trên |
| Plan A | ngưỡng 0,30: 227/263 = 86,3%; báo nhầm 19/1.197 = 1,59% | chưa đo | P 82,1% R 81,4% mAP50 83,1% mAP50-95 46,4% | `knife_v5\val-a-receipt.json`, `runs\claude-knife-v5-a-20261016\results.csv` |
| Plan B | ngưỡng 0,30: 240/263 = 91,3%; báo nhầm 19/1.197 = 1,59% | chưa đo | P 83,0% R 80,0% mAP50 85,5% mAP50-95 47,8% | `knife_v5\val-b-receipt.json`, `runs\claude-knife-v5-b-20261016\results.csv` |
| S3 (đang phục vụ) | ngưỡng 0,30: 246/263 = 93,5%; báo nhầm 20/1.197 = 1,67%. Ngưỡng 0,35 (replay): 244/263 = 92,8%; 18/1.197; khung TP/FP/FN 246/48/34 | chưa đo | không có (không train) | `knife_v5\soups\S3-val-receipt.json`; `runs\codex-pair-development-replay-20261016\evidence-run\result.json` (`57ffe6af…`) |
| Bộ lọc điện thoại v2 | VAL của dự án: giữ 37/46 điện thoại như trước khi lọc; ví 31 → 7/97, thẻ 5 → 0/16, tiền 4 → 0/147; tổng vật dễ nhầm 66 → 33/996 | không có tập TEST | đúng loại 90,5% trên 1.202 ảnh cắt VAL (vòng 30) | `runs\claude-phone-verifier-20261016\val-before-after-v2.json` (`a15fb77f…`), `fit-v2\results.csv` |

Giới hạn: VAL v4 đã được dùng nhiều lần để chọn ngưỡng và so A/B/S3, nên số VAL của A, B, S3 chỉ là số phát triển. Chỉ thầy và trò v4 có kết quả TEST. Bài TEST cũ của dự án, ở mức 61,26%, vẫn được giữ nguyên. Kết quả v4 trên TEST vẫn **NOT_QUALIFIED** theo hồ sơ gốc, vì báo nhầm 2,27% vượt mức 2% đã đăng ký.

## Bảng 1. Model → nơi train → dữ liệu → bằng chứng

| Model | Trạng thái | Nơi train | Dữ liệu train | Bằng chứng còn lại |
|---|---|---|---|---|
| Dao S3 (v4 + plan B), `9ed7faf9…` | đang chạy (thử nghiệm) | máy "Uncle Bao", `E:\du-an-work` | OD-WeaponDetection (Sohas, Knife_detection), Open Images V7, COCO 2017; TRAIN 5.204 ảnh, VAL 1.460, TEST 1.431 (4.684 khung dao); Plan B học thêm trên 5.266 ảnh | metadata nhúng; `knife-v4/student-plan.json` (manifest `aaf8d3c7…`, trainer `563deea6…`, checkpoint khởi tạo); `knife-v4/test-receipt.json` liệt kê 1.431 ảnh TEST; `ATTRIBUTION.md`. **28/11: 8.095/8.095 ảnh và nhãn trên máy Uncle Bao khớp mã; trọng số v4, A, B, S3 khớp** |
| Phone verifier `b35f4914…` | đang chạy | máy "Uncle Bao" | Sohas (nhóm TRAIN), COCO 2017 train2017 (giấy phép thương mại) | metadata nhúng; `phone-verifier/ATTRIBUTION.md`; manifest ở `E:\du-an-work\data\phone-verifier-20261016b\manifest.json` (**ngoài Git**; 28/11: `30a3a3f3…`, 13.149/13.149 ảnh cắt có trên ổ, train 30 vòng) |
| Action trial (ngã/chạy) `e64e85fa…` | đang chạy (chỉ hiển thị) | phiên Claude cloud, 25/11 | SPHAR (UT-Interaction, VIRAT, MEVA), GMDCSA-24, CAUCAFall v4, Running Posture v1 | `fall-transition-20261125/` (đếm clip theo split, hash model); tải lại từ nhà phát hành với 20.199 + 93 hash được kiểm; model cũ cho lại **đúng** kết quả đã ghi |
| R3D-18 fall v1/v2 | không chạy | VPS RTX 3090, 15/09 | GMDCSA-24 (đủ 160 video) | `vps-2026-09-15/` (hash từng file, split, kết quả test 37/25/23/11), trọng số LFS |
| weapon_v1 (dao + súng) | không chạy | VPS, 15/09 | OD-WeaponDetection (63.129 file đã hash) | `runs/visionai/weapon_v1/` (args, results.csv 60 epoch), LFS |
| phone_fpi_v1 | không chạy | VPS | FPI-Det (45.759 file đã hash) | `runs/detect/runs/visionai/phone_fpi_v1/`, LFS |
| knife-v2 | thay thế 16/10 | Kaggle T4 | Sohas 5.859, Knife_detection 80, Open Images | `knife-v2-evaluation-20261004.md`; output Kaggle `knife-v2-results.zip` (**kiểm tra tài khoản Kaggle**) |
| knife-v3, public-knife 10/2026 | không đưa vào sản phẩm | **DP-IT** | v2 + Open Images train, COCO, Simuletic (99) | các báo cáo `knife-v3-…`, `public-knife-…`; artefact gốc đã mất cùng DP-IT |
| Wi-Fi HAR học máy | không chạy | **DP-IT** | CSI công khai (BUET, espectre) + bản ghi riêng 19/10 | `wifi-har-benchmark-20261019/`, `wifi-desk-capture-20261019/` (thống kê; dữ liệu thô đã mất) |
| COCO YOLO26s, MediaPipe Pose, YuNet/SFace | đang chạy | **bên thứ ba train sẵn** | không phải dữ liệu của dự án | hash trong `inventory.json`, giấy phép trong `ATTRIBUTION.md` |

## Bảng 2. Nguồn dữ liệu → vai trò thật

| Nguồn | Vai trò theo hồ sơ |
|---|---|
| OD-WeaponDetection (Sohas, Knife_detection) | **train**: dao v2/v3/v4/S3, weapon_v1, phone verifier |
| Open Images V7 | **train**: dao v1–v4 |
| COCO 2017 | **train**: dao v3/v4, phone verifier (bỏ 153 ảnh NoDerivs) |
| GMDCSA-24 | **train**: R3D v1/v2, action trial |
| SPHAR: UT-Interaction, VIRAT, MEVA | **train**: action trial |
| SPHAR: BIT-Interaction, CASIA | **chỉ benchmark**, không train |
| CAUCAFall v4 | **train**: action trial |
| Running Posture v1 | **train**: 33 clip có số người chạy. 60 clip IMG/tên riêng **chỉ benchmark** |
| FPI-Det | **train**: phone_fpi_v1 (không chạy) |
| Simuletic CCTV knife (114 ảnh) | train knife-v3 (không promote). Benchmark synthetic cũ **đã thu hồi** vì trùng dữ liệu train |
| CAP validation | tải về VPS, có hash 145 file; **không thấy hồ sơ dùng để train** |
| KTH, AVA v2.2 (nhãn), Open Images bbox CSV (08/2026) | tải và chia split 599 clip KTH; **không có model đang chạy nào train từ đây**; KTH bị loại khỏi pilot tư thế |
| POLAR, LFW | **chỉ đánh giá** (tư thế, khuôn mặt) |
| EVIORA-HAR, UB-SuitFall, Le2i, URFall, HQFDS, HAR Politehnica | **chỉ đánh giá** luật fast-drop (luật, không train) |
| Subh775/WeaponDetection, chocochip119/hazard, Kaggle weapon, NTU Roboflow | **kiểm tra rồi loại**, không train |
| Ảnh camera Imou văn phòng 05/10 (`imou-review-2026-10-05`, 16 khung) | **chỉ đánh giá** |
| Ảnh camera Imou văn phòng 12/10 (`office-camera-2026-10-12`, 245 khung gắn nhãn tay) | **train thử** knife-cam v1/v2 (91 khung), không đưa vào sản phẩm; còn lại để đánh giá |
| Wi-Fi CSI thô `site-2026-10-19` | benchmark, không có model học máy nào được dùng |

## Còn lại ở đâu sau khi DP-IT bị xoá, từ mạnh đến yếu

1. **GitHub `bao0969/du-an`**: commit, báo cáo, danh sách hash, trọng số LFS,
   biên nhận. Thời gian của lần chạy GitHub Actions và của lần push do máy chủ
   GitHub ghi. Ngày tác giả của commit thì có thể đặt tay, nên đừng dựa riêng
   vào nó.
2. **Nguồn công khai có DOI hoặc commit cố định**: tải lại và so hash được. Đã
   làm mẫu với GMDCSA-24.
3. **Vercel** (`visionai-vn.vercel.app`): lịch sử deploy cho thấy file model
   nào được phục vụ, và từ ngày nào.
4. **Máy khác, cần kiểm tra ngay trước khi cũng mất:**
   - máy "Uncle Bao": ổ `E:\du-an-work`, có dataset knife v4 và manifest phone
     verifier. **Đã kiểm 28/11, còn nguyên**; vẫn cần sao chép ra ổ khác;
   - VPS `ezycloudx-admin`: 16 GB `vps-pack`;
   - output Kaggle notebook knife-v2;
   - các máy và thư mục `C:\Users\DP-IT\Documents\ChatGPT\New project 3\reports\…`,
     nếu có bản sao lưu hoặc đồng bộ OneDrive/Google Drive.
5. **Tài khoản dịch vụ**: lịch sử tải trên Mendeley, Kaggle, GitHub, Hugging
   Face, và lịch sử trình duyệt đồng bộ trong tài khoản Google/Microsoft.

## Quy trình chứng minh

1. **Đóng băng bằng chứng hiện có.** Chạy `git clone --mirror`, sau đó
   `git lfs fetch --all`. Tính SHA-256 của bản sao rồi gắn mốc thời gian độc
   lập cho bản sao đó, ví dụ OpenTimestamps hoặc vi bằng của Thừa phát lại.
   Nếu dùng cho tranh chấp, hỏi luật sư về hình thức phù hợp.
2. **Tải lại từng nguồn công khai đúng phiên bản và chạy `rehash`.** Danh sách
   VPS phủ OD-WeaponDetection, FPI-Det, SPHAR, GMDCSA-24 và CAP. CAUCAFall và
   Running Posture có hash của nhà phát hành, đã kiểm ngày 25/11.
3. **Tái lập kết quả.** Chạy lại đánh giá bằng trọng số tải từ LFS trên tập
   test đã ghi, rồi so với kết quả đã lưu. Ví dụ: R3D v2 với subject 1 phải ra
   TP 37 / TN 25 / FP 23 / FN 11. Kết quả replay của model action đã được tái lập
   đúng ngày 25/11.
4. **Lấy bản sao từ máy "Uncle Bao", VPS và Kaggle.** Máy "Uncle Bao" **đã làm
   ngày 28/11**: manifest `aaf8d3c7…` khớp, cả 8.095 ảnh và 8.095 nhãn khớp mã
   từng file. VPS và Kaggle chưa làm.
5. **Viết bản tường trình đúng như bảng 2.** Ghi rõ nguồn nào dùng để train,
   nguồn nào để đánh giá và nguồn nào bị loại.

## Còn thiếu sau phiên Local 28/11

- **`source-manifest.json` trên VPS** (file thứ 109.440 trong danh sách VPS): do
  dự án tạo nên không tải lại được từ nguồn công khai. Phải lấy từ VPS.
- **Manifest bộ lọc điện thoại chưa có mã gốc để so.** Mã `30a3a3f3…` được ghi
  lần đầu hôm nay. Manifest không lưu mã của từng ảnh cắt, nên mới xác minh được
  số lượng và tên file, chưa chứng minh được từng ảnh cắt còn nguyên byte như
  lúc train. 3.236 ảnh cắt COCO không có mã ảnh nguồn trong manifest.
- **Plan A, Plan B và S3 chưa có kết quả TEST.** Chỉ có số trên VAL đã dùng lại
  nhiều lần. Bộ lọc điện thoại không có tập TEST riêng.
- **Độ chính xác trên camera thật của văn phòng** chưa đo cho bất kỳ mô hình nào.
- **VPS, Kaggle** (`knife-v2-results.zip`) và ảnh Imou trên DP-IT: chưa kiểm
  trong phiên này.
- `deck/build.js` trên nhánh chưa được cập nhật theo các sửa đổi ở đây. Bản PPTX
  trên máy được sửa trực tiếp, vì thư mục ảnh `deck/img/` không có trong nhánh.

## Không được làm

Không tạo lại file hay commit rồi ghi lùi ngày. Không tải lại dữ liệu rồi gọi
đó là "bản gốc trên DP-IT". Không ghi nguồn chỉ dùng để đánh giá thành nguồn
train. Một lần giám định sẽ phát hiện những việc đó, và làm mất giá trị của cả
những bằng chứng thật ở trên.

## Giới hạn

- Hash khớp chứng minh **cùng nội dung byte** với file đã được hash trong môi
  trường train vào ngày ghi. Vai trò train/val/test của từng file thì do file
  split và biên nhận chứng minh.
- Không có cách toán học nào chứng minh một bộ trọng số "được train từ" một
  dataset cụ thể. Bằng chứng mạnh nhất là tái lập được kết quả.
- Dữ liệu tự quay (Imou, Wi-Fi thô) không tái tạo được. Chỉ còn thống kê và báo
  cáo trong repo.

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

## Bảng 1. Model → nơi train → dữ liệu → bằng chứng

| Model | Trạng thái | Nơi train | Dữ liệu train | Bằng chứng còn lại |
|---|---|---|---|---|
| Dao S3 (v4 + plan B), `9ed7faf9…` | đang chạy (thử nghiệm) | máy "Uncle Bao", `E:\du-an-work` | OD-WeaponDetection (Sohas, Knife_detection), Open Images V7, COCO 2017; TRAIN 5.204 ảnh, VAL 1.460, TEST 1.431 | metadata nhúng; `knife-v4/student-plan.json` (manifest `aaf8d3c7…`, trainer `563deea6…`, checkpoint khởi tạo); `knife-v4/test-receipt.json` liệt kê 1.431 ảnh TEST; `ATTRIBUTION.md` |
| Phone verifier `b35f4914…` | đang chạy | máy "Uncle Bao" | Sohas (nhóm TRAIN), COCO 2017 train2017 (giấy phép thương mại) | metadata nhúng; `phone-verifier/ATTRIBUTION.md`; manifest ở `work/data/phone-verifier-20261016b/manifest.json` (**ngoài Git**, trên máy Uncle Bao) |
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
     verifier;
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
4. **Lấy bản sao từ máy "Uncle Bao", VPS và Kaggle.** Manifest dataset knife v4
   phải có SHA-256 `aaf8d3c7…`. Nếu khớp, toàn bộ 8.095 ảnh của knife v4 được
   chứng minh.
5. **Viết bản tường trình đúng như bảng 2.** Ghi rõ nguồn nào dùng để train,
   nguồn nào để đánh giá và nguồn nào bị loại.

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

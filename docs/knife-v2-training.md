# knife-v2: train lại model dao trên GPU miễn phí

Lý do: `reports/recognition-audit-20261003.md` cho thấy knife-v1 (train trên ảnh Open Images) gần như không thấy dao **cầm trên tay ở góc camera giám sát**. Pipeline cảnh báo đã đúng, nhưng model thì phải train lại.

## Chạy

Mở `training/knife_v2_kaggle.ipynb` trên Kaggle (GPU T4/P100, Internet On) rồi chọn **Save & Run All**. Notebook đã nhúng sẵn các script bên dưới, nên không cần clone repo private. Hướng dẫn chi tiết nằm ở ô đầu tiên của notebook. Thời gian chạy khoảng 2–3 giờ, trong quota miễn phí khoảng 30 giờ/tuần của Kaggle.

| File | Việc |
|---|---|
| `training/prepare_knife_v2_dataset.py` | Ghép Open Images (đúng quy tắc và seed của v1) với OD-WeaponDetection Sohas/Knife_detection, gom ảnh thành nhóm theo bản ghi (ảnh lab gom theo vị trí camera), chỉ gộp nhóm khi ảnh là bản sao thật (dHash ≤ 2), rồi chia train/val/test theo nhóm |
| `training/configs/knife-v2-gpu.yaml` | YOLOv8n-oiv7, ảnh 512, mosaic đầy đủ cho vật nhỏ, early stopping |
| `training/export_knife_onnx.py` | Xuất ONNX `[1,3,512,512] → [1,5,5376]`, opset 17, không NMS; từ chối nếu sai shape; ghi entry cho `public/models/manifest.json` |
| `training/evaluate_knife_candidates.py` | Chấm v1 và v2 qua đúng pipeline dashboard (resize 960px, letterbox 0x72, NMS IoS>0.45). Ngưỡng chọn trên val, test chỉ chạy một lần, có kiểm tra rò dữ liệu và cổng so sánh |
| `tests/test_knife_v2_dataset.py` | Kiểm tra quy tắc gom nhóm, chia split, decode, NMS |

## Điều đã kiểm tra trong lúc viết

- Split của nhà phát hành OD-WeaponDetection **bị rò**: ví dụ `ABbframe…`, `KravMagaTraining…` có mặt ở cả train lẫn test. Script bỏ split đó và tự chia lại theo nhóm.
- `Knife_detection` phần lớn trùng khung hình với Sohas (cùng tên `knife_*`, `KravMaga*`…). Script chỉ lấy thêm những ảnh không trùng.
- Thư mục YOLOv5 trên GitHub có 5.002 ảnh train và 857 ảnh test, nhiều hơn con số mà audit 03/10 dùng (394 ảnh test). Bản audit dùng một bản sao khác, nên số liệu hai bên không so trực tiếp được.
- Đã chạy toàn bộ notebook trên CPU với dữ liệu mẫu. ONNX xuất ra (12,2 MB, gần bằng v1) load được bằng `onnxruntime-web` 1.30 wasm 1 luồng như worker, output `[1,5,5376]`, khoảng 0,45 s/lần. Box giải mã khớp Ultralytics (IoU 0,93–0,99).

## Chưa làm được và cần quyết định

- **Giấy phép.** OD-WeaponDetection là CC BY-SA 4.0. Dùng để thử nghiệm thì được; trước khi bán sản phẩm có model này cần xác định nghĩa vụ ShareAlike có áp dụng cho trọng số không. Simuletic ghi giấy phép không nhất quán (CC BY 4.0 trong mô tả, CC BY-NC-SA 4.0 trong metadata Kaggle) nên mặc định tắt.
- **Chưa phải số đo trên camera thật.** Cổng `CANDIDATE_BETTER` chỉ có nghĩa là v2 hơn v1 trên dữ liệu công khai đã giữ riêng. Muốn thay `public/models/knife/model.onnx` thì phải có golden set quay từ chính camera đang dùng, chấm bằng `training/evaluate_golden_cctv.py --training-manifest training_groups.json`.
- Toàn bộ ảnh lab của Sohas quay trong cùng một phòng, nên test lab là "cùng cảnh, khác bản ghi". Chạy `--lab-policy test-only` nếu muốn kiểm tra khả năng tổng quát sang cảnh mới (đổi lại sẽ không có ảnh lab để train).

# Điểm yếu: nhận diện trên camera giám sát so với webcam USB

Ghi lại ngày 22/10/2026 để dùng cho báo cáo. Cùng một app, cùng các model, nhưng webcam
USB (UGREEN, đặt trên bàn, ở nhà) cho kết quả tốt trong khi camera giám sát Imou ở văn
phòng cho kết quả kém. Mục này giải thích vì sao, kèm số đo và chỗ nào chưa đo.

> "Webcam UGREEN nhận diện tốt" là quan sát của chủ dự án, **chưa có số đo**. Các con số
> bên dưới là đo trên ảnh camera văn phòng và trên ảnh COCO công khai.

## Tóm tắt

Model không thay đổi giữa hai camera; khác nhau là **ảnh đưa vào model**. Webcam trên bàn
cho ảnh giống ảnh model được huấn luyện (gần, ngang tầm mắt, rõ nét, một người). Camera
giám sát cho ảnh nhỏ, nén, nhìn từ trên cao bằng ống kính góc rộng, nhiều người che nhau.

## Các điểm yếu

### 1. Vật nhỏ không đủ điểm ảnh

- Camera Imou chạy luồng phụ **640×480** (qua Imou Cloud, luồng HD tốn lưu lượng và có thể
  là H.265). Con dao trong ảnh văn phòng có kích thước trung vị khoảng **58 px** (căn bậc
  hai diện tích hộp), điện thoại còn nhỏ hơn.
- Webcam USB 4K đặt gần người: người và vật chiếm phần lớn khung hình.

### 2. Model dao gần như không thấy dao trên camera này

Model dao đang chạy (bản thử nghiệm S3, YOLO11s 512, ngưỡng 0,35), chạy đúng như dashboard
(cả khung hình và vùng tay quanh từng người), trên ảnh văn phòng 12/10/2026 đã gán nhãn tay:

| Ngưỡng | Buổi a/b: khung có dao bắt được | Buổi c: khung cầm dao có hộp dao | Hộp dao trên khung không cầm dao |
| --- | --- | --- | --- |
| **0,35 (production)** | **2 / 91** | **8 / 76** | 0 / 64 và 0 / 14 |
| 0,15 | 10 / 91 | 25 / 76 | 0 / 64 và 0 / 14 |
| 0,05 | 15 / 91 | 42 / 76 | 1 / 64 và 1 / 14 |

- Điểm của model trên con dao thật: trung vị 0, p90 0,175. Đây là **khoảng cách miền dữ
  liệu**, không phải do ngưỡng: hạ ngưỡng cũng chỉ bắt được khoảng một nửa.
- Cùng model đó trên tập VAL công khai bắt được 244/263 ảnh dao (xem `PROJECT_STATUS.md`,
  mục S3 ngày 16/10). Tập âm văn phòng quá nhỏ (14–64 khung) nên "0 báo nhầm" chưa đủ tin.
- Tinh chỉnh bằng 91 khung văn phòng (12/10) từng đưa camera lên 86% nhưng báo nhầm trên
  ảnh công khai tăng từ 5,3% lên 11,2%; vòng sau giữ được ảnh công khai thì mất camera (26%).
  Quá ít dữ liệu camera.

### 3. Người che nhau bị gộp mất (đã sửa một phần)

- Trên một khung camera văn phòng, model chấm người ngồi ở bàn phía sau 0,46 (trên ngưỡng
  0,35) nhưng app xóa vì hộp của họ nằm trọn trong hộp người ngồi phía trước.
- Đã sửa ở `15b5d58`: chỉ coi là trùng khi hộp trong còn lớn ít nhất 20% hộp ngoài. Đo trên
  770 ảnh COCO có người (chọn trên một nửa, xác nhận nửa kia): tìm thấy người 70,0 → 72,9% /
  66,0 → 68,4%; người bị che 57,5 → 67,8% / 57,3 → 65,3%; thêm 14 / 10 hộp không khớp trên
  khoảng 1.450 / 1.600 người. **Chưa đo trên ảnh camera văn phòng.**
- Người quay lưng ở tiền cảnh chỉ nhận được một hộp trùm gần hết khung (0,87): model bỏ sót,
  không sửa được bằng bộ lọc.

### 4. Người đứng bị gắn "Ngồi"

- Tư thế lấy từ khớp xương (MediaPipe) khi thấy hông và đầu gối; nếu không, đoán theo tỉ lệ
  hộp (cao/rộng ≥ 2,3 là đứng).
- Ở văn phòng, bàn và người khác che chân: pose không kết luận, hộp chỉ còn nửa trên (tỉ lệ
  khoảng 1,6) nên bị đọc là "Ngồi". Đã ghi nhận từ 28/09 (`docs/measurement-status.md`).
- Trên POLAR (ngang tầm mắt), pose rồi hộp giảm đứng-thành-ngồi từ 20,9% xuống 9,0%. **Camera
  đặt cao chưa đo.**

### 5. Ảnh nén và góc nhìn khác dữ liệu huấn luyện

- Video Imou nén mạnh để truyền qua mạng: mờ, nhòe khi chuyển động, thiếu tương phản (ảnh
  văn phòng ngày 22/10 trông xám, có lúc bị coi là "khung hình quá tối hoặc bị che").
- COCO, POLAR và các tập dao công khai chủ yếu là ảnh chụp gần, ngang tầm mắt. Camera giám
  sát góc rộng nhìn từ trên xuống là miền "lạ" với model.
- App có chế độ "Webcam đặt trên bàn" cho webcam; camera giám sát không có chế độ tương ứng.

### 6. Phụ thuộc Imou Cloud

- Xem qua Imou Cloud (`liveMode: 'proxy'`) tiêu lưu lượng của tài khoản Imou Open Platform.
  Ngày 22/10 tài khoản hết lưu lượng (mã 11003): Imou vẫn trả link nhưng video là ảnh báo
  lỗi, dashboard đọc thành "khung hình quá tối".
- Đi đường RTSP nội bộ thì không tốn lưu lượng nhưng chỉ dùng được trên máy cùng mạng, qua
  VisionAI Desktop (cần bản 0.2.1 trở lên: bản 0.2.0 truyền `-stimeout` mà FFmpeg 6.1 từ chối).

## Muốn camera giám sát tốt hơn thì cần gì

1. **Luồng HD** (RTSP `subtype=0`) thay cho 640×480; nếu là H.265 thì Desktop tự chuyển mã.
2. **Đặt camera gần và thấp hơn**, góc hẹp hơn, đủ sáng.
3. **Dữ liệu thật của chính camera**: vài trăm khung có nhãn (cầm dao, cầm điện thoại, đứng,
   ngồi, cảnh trống) để đo và tinh chỉnh; quy trình ở `docs/imou-knife-data.md` và
   `docs/measurement-status.md`.
4. **Cách đoán tư thế khi bị che chân** (ví dụ dựa vào độ cao đầu so với mặt bàn), chỉ đưa
   lên khi đo trên ảnh camera thật tốt hơn.

## Nguồn số liệu

- Ảnh văn phòng có nhãn: `~/Downloads/du-an-data/office-camera-2026-10-12/` (`labels_ab.json`,
  `truth_c.json`, `score_frames.py`); không nằm trong repo vì có hình người thật.
- Đo bộ lọc người: ảnh COCO val2017 trong `~/Downloads/du-an-data/coco-val2017`, cùng cách
  giải mã như dashboard; chú thích trong `app/vision-base.ts` (`PERSON_CONTAINED_MIN_AREA_RATIO`).
- `PROJECT_STATUS.md`, các mục ngày 22/10/2026.

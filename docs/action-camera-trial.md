# Thử nhận diện đánh nhau và té ngã trên camera

Cập nhật 01/11/2026 theo yêu cầu chủ dự án: train lại và đưa vào bản chính để thử.

## Cách thử

1. Mở VisionAI, chọn nguồn camera.
2. Giữ **Bật thử** trong mục **Thử nhận diện hành động** rồi bấm **Bật camera**.
3. Để camera thấy rõ người và chuyển động trong vài giây. Với đánh nhau cần thấy
   cả hai người; người quá nhỏ hoặc bị khuất có thể không có khung xương để chấm.
4. Đọc kết quả ngay dưới hàng điều khiển camera: **Nghi đánh nhau** hoặc **Nghi té ngã**,
   mã người, điểm mô hình và số lần phát hiện trong lượt chạy. Các lần cùng loại
   cách nhau không quá 5 giây được gộp thành một lần.
5. Dừng camera trước khi bỏ chọn **Bật thử**. Mở camera lại sẽ bắt đầu lượt mới.

Điểm mô hình không phải độ chính xác trên camera. Không vượt ngưỡng chỉ có nghĩa
là model chưa phát hiện được; không xác nhận cảnh đó an toàn. Chưa đủ khung xương,
model lỗi, mất hình hoặc kết quả quá 2 giây đều không được hiển thị thành kết quả mới.
Sau khi dừng, số lần trước đó vẫn đọc được nhưng kết quả trực tiếp bị xóa.

Đây là **nhận diện thử nghiệm hiển thị trên màn hình**, chưa thêm vào lịch sử
cảnh báo hay Telegram. Các cảnh báo dao/điện thoại/vùng giám sát vẫn do bộ quyết
định hiện có xử lý. Các nhãn đấm/tát/cầm vũ khí nói chung vẫn chưa có model riêng.

## Cấu hình

Nhận diện hành động và pose mặc định bật trong mã nguồn. Có thể tắt cả tính năng
khi build bằng `NEXT_PUBLIC_VISIONAI_ACTION_SHADOW=off`, hoặc tắt pose bằng
`NEXT_PUBLIC_VISIONAI_POSE_POSTURE=off` (hành động cũng không chạy). Công tắc trên
giao diện áp dụng cho lượt camera kế tiếp, không lưu thay đổi cấu hình máy chủ.

Pose được yêu cầu khoảng ba lần mỗi giây khi bật thử. Nếu máy quá chậm, worker
vẫn tự nghỉ để tránh quá tải; xem nhịp pose và số cửa sổ chấm trong Chẩn đoán kỹ thuật.
Model JSON được kiểm SHA-256 trước khi chấm khung xương. Bản thử chỉ tải thêm model
khi mở camera với công tắc bật.

## Dữ liệu và giới hạn

Lần train này bổ sung 100 clip CAUCAFall (té ngã, cúi nhặt đồ, quỳ, ngồi xuống,
đi bộ, nhảy), cùng tập SPHAR đã lọc giấy phép và GMDCSA-24. Nhãn bắt đầu ngã của
CAUCAFall được đổi từ khung hình sang giây theo FPS video để đoạn trước khi ngã
không mang nhãn ngã. Khung xương được lấy ở 3 Hz, rồi lấy mẫu theo nhịp trình duyệt.

Chia train/validation/test theo người hoặc nhóm quay; BIT-Interaction/CASIA
chỉ dùng đo ngoài nguồn, không huấn luyện. Chọn model và ngưỡng trên validation,
giữ test riêng. Kết quả chi tiết, so sánh model cũ/mới và giới hạn nằm ở
`reports/action-camera-trial-20261101.md`. Đây vẫn chưa phải số đo camera của chủ dự án.

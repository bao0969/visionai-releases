# Thử nhận diện té ngã và chạy trên camera

Cập nhật 01/11/2026 sau phản hồi chưa thấy kết quả khi chạy tại chỗ: sửa bước lấy
khung xương, nhịp xử lý và hiển thị nhãn trực tiếp. Tập trung té ngã/chạy.

## Cách thử

1. Mở VisionAI, chọn nguồn camera.
2. Giữ **Bật thử** trong mục **Thử nhận diện hành động** rồi bấm **Bật camera**.
3. Để camera thấy rõ toàn thân, nhất là chân khi chạy, trong vài giây. Người quá
   nhỏ hoặc bị khuất có thể không có khung xương để chấm.
4. Đọc nhãn **Nghi chạy · thử** hoặc **Nghi té ngã · thử** trên khung người và bảng
   ngay dưới hàng điều khiển camera: **Nghi chạy** hoặc **Nghi té ngã**,
   mã người, điểm mô hình và số lần phát hiện trong lượt chạy. Các lần cùng loại
   cách nhau không quá 5 giây được gộp thành một lần.
5. Dừng camera trước khi bỏ chọn **Bật thử**. Mở camera lại sẽ bắt đầu lượt mới.

Điểm mô hình không phải độ chính xác trên camera. Điểm cao vẫn cần đủ chuyển động
và xác nhận liên tiếp; giao diện giải thích khi đang xác minh hoặc chưa đủ bằng chứng.
Té ngã cần một lần đổi tư thế nhanh trong khoảng 1 giây: hông hạ xuống nhanh kèm
thân nghiêng/gần sàn, **hoặc** thân xoay từ 40° trở lên, **hoặc** hông rơi từ 30%
kích thước người trở lên (thêm ngày 25/11/2026 để bắt ngã ngửa khỏi ghế và ngã về
phía camera). Người đã nằm yên hoặc nằm xuống chậm không có bước này. Cúi người hay
ngồi xuống nhanh cũng qua bước này, nên chính điểm mô hình (ngưỡng 0,95) phải loại
chúng; chạy cần nhiều khoảng
chuyển động chân rõ và thân đứng. Cần ít nhất hai lần chấm kéo dài 0,3 giây (ngã)
/ 0,8 giây (chạy). Chân không cần đổi vị trí chéo nhau trong ảnh lấy mẫu.
Không phát hiện không xác nhận cảnh đó an toàn. Chưa đủ khung xương,
model lỗi, mất hình hoặc kết quả quá 2 giây đều không được hiển thị thành kết quả mới.
Sau khi dừng, số lần trước đó vẫn đọc được nhưng kết quả trực tiếp bị xóa.

Nếu chưa thấy nhãn, nhìn dòng **Đã lấy … khung xương · … lần chấm hành động**.
Không có khung xương khác với có khung xương nhưng mô hình chưa xác nhận động tác.
Nếu nhịp lấy mẫu chậm, bảng sẽ báo máy đang xử lý chậm. Với webcam nhìn toàn phòng,
bỏ chọn chế độ **Webcam đặt trên bàn, người ngồi trước máy** để tránh áp dụng giả
định đang ngồi cho người chạy/đứng. Giả định này thuộc phần tư thế, không phải kết quả chạy.

Đây là **nhận diện thử nghiệm**. Mặc định chỉ hiển thị trên màn hình; nếu tick
**Gửi cảnh báo khi nghi té ngã (thử nghiệm)**, mỗi lần nghi té ngã được lưu vào lịch
sử và gửi Telegram/Messenger với nhãn "thử nghiệm, cần kiểm tra" và tên người nếu đã
nhận diện bằng khuôn mặt. Các cảnh báo dao/điện thoại/vùng giám sát vẫn do bộ quyết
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

Lần train này dùng CAUCAFall (té ngã, cúi nhặt đồ, quỳ, ngồi xuống,
đi bộ, nhảy), SPHAR đã lọc giấy phép, GMDCSA-24 và Running Posture Analysis v1
(CC BY 4.0, Ian Chester Tabumpama). 93 video chạy được kiểm hash, chỉ 33 video có
mã người nhất quán được chia theo người vào train/validation/test; 60 video chưa
xác định nhóm người chỉ đo riêng, có thể trùng người với nhóm đã train.
Nhãn bắt đầu ngã của
CAUCAFall được đổi từ khung hình sang giây theo FPS video để đoạn trước khi ngã
không mang nhãn ngã. Khung xương được lấy ở 3 Hz, rồi lấy mẫu theo nhịp trình duyệt.

Chia train/validation/test theo người hoặc nhóm quay; BIT-Interaction/CASIA
chỉ dùng đo ngoài nguồn, không huấn luyện. Chọn model và ngưỡng trên validation,
giữ test riêng khi chọn ngưỡng. Phát lại đúng bộ xử lý trình duyệt (bản 25/11/2026):
bắt 13/23 clip ngã (trước đó 9/23), nhầm 2/81 clip âm tính (không đổi); chạy bắt
6/7, nhầm 0/97. 83 clip test không chấm được không được tính là đúng. Model được
train lại với cảnh "nằm xuống giường" có trọng số gấp 5 vì đó là cảnh dễ nhầm nhất.
Đây vẫn là bản thử, **còn bỏ sót 10/23 cú ngã**, chưa phù hợp cảnh báo tự động.
Kết quả chi tiết và giới hạn ở `reports/fall-transition-20261125.md`.
Đây vẫn chưa phải số đo camera của chủ dự án. Đánh nhau tạm không được chấm trong bản này.

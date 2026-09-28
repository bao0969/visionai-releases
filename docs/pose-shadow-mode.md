# Pose shadow: đánh giá tư thế mà không đổi cảnh báo

Trạng thái 28/09/2026: `sitting` và `standing` trong production vẫn đến từ
`inferCoarsePosture()` (tỉ lệ hộp người) và phiếu theo track. Bbox chỉ chứa hình
dáng nhìn thấy được, nên người ngồi thẳng, người đứng bị cắt chân, người cúi và
góc CCTV từ trên cao dễ trùng tỉ lệ. Hộp quá hẹp trả `unknown`; phiếu theo track
giảm nhấp nháy nhưng không biến một quan sát sai lặp lại thành bằng chứng đúng.
Một khung mới trả `unknown` hiện hủy phiếu tư thế cũ của cùng track; người chạm
mép ảnh cũng trả `unknown`. Điều này bảo vệ `sitting_phone` khỏi nhãn ngồi cũ
khi thân người bị cắt. Người đứng sau bàn nhưng hộp vẫn nằm trọn trong ảnh có
thể tiếp tục bị nhầm là ngồi; cần dữ liệu có nhãn và pose để xử lý ca này.

`app/pose-assets.ts` khai báo MediaPipe Pose Landmarker Full, nguồn, Apache-2.0
và SHA-256. Worker CPU riêng xác minh hash model trước khi chạy. Lệnh
`pnpm run models:verify` đã xác minh ba artefact pose tại checkout này; các
checkout khác vẫn phải chạy gate đó trước khi thử shadow. Không lấy model khác
hoặc thay ngưỡng production.

Shadow **mặc định tắt**. Chỉ một bản build thử nghiệm với
`NEXT_PUBLIC_VISIONAI_POSE_SHADOW=on` mới tạo worker. Cờ này không phải cờ
promotion. Worker nhận tối đa 6 crop mỗi lần và không quá một lần/giây. Timeout
khởi tạo 15 giây, timeout mỗi khung 1,5 giây; vượt ngân sách CPU shadow 300 ms
thì lùi 5 giây. Timeout chấm dứt worker, lỗi được đếm, kết quả quá cũ hoặc sai
phiên camera bị bỏ. Khi stream gián đoạn, thống kê và identity theo track được
xoá để không ghép hai người khác nhau. Các giá trị này là giới hạn tài nguyên
thử nghiệm, không phải ngưỡng nhận diện hay kết quả đo camera.

Worker lỗi lần thứ hai trong khoảng cooldown sẽ chờ 30 giây rồi thử lại một lần;
sau tối đa hai lần khởi động lại thì báo lỗi. Dừng camera hủy lịch thử lại. Crop
cho MediaPipe là hình vuông chứa hộp người, được dịch vào trong khung ở các mép;
hộp không thể nằm trọn trong một crop vuông sẽ không gửi cho worker. Đây là thay
đổi hình học đầu vào của **ứng viên shadow** và cần kiểm tra lại trên footage
thật; nó không chứng minh cảnh báo MediaPipe đã biến mất hoặc tăng độ chính xác.

Diagnostics ghi số lượt so sánh, đồng thuận, hai hướng bất đồng, số `unknown`
của production được pose phân loại, số pose vẫn `unknown`, và độ trễ p50/max.
Thống kê theo track chỉ giữ tối đa 64 ID trong bộ nhớ của phiên camera hiện tại;
UI hiển thị ba ID gần nhất. Chúng là **số quan sát**, không phải số người duy
nhất và không phải độ chính xác. ID switch có thể tách một người thành hai
track; không thể xác định switch thật chỉ bằng hai dự đoán. Mọi đầu ra shadow
chỉ đi đến diagnostics. `sitting_phone`, `knife_holder`, intrusion, crowd,
tracking production và Telegram vẫn đọc dữ liệu cũ.
Độ trễ hiển thị là thời gian xử lý cả batch crop trong worker (tạo crop và
`detect()`), không phải độ trễ riêng cho một người hay thời gian từ camera đến
cảnh báo.

Báo cáo rà soát Claude chạy một ảnh stock người ngồi và thấy shadow đồng thuận
9/9 lượt với heuristic, p50 162 ms trong môi trường thử trước thay đổi crop.
Đây là smoke test trên **một ảnh**, không phải benchmark CCTV hay số đo của
bản hiện tại. Ảnh đứng và `unknown` chưa được xác minh ở trình duyệt. Imou
local trả 502 khi thiếu các biến cấu hình Imou; vì vậy chưa có kết quả pose từ
camera Imou trong phiên đó. Một lần `/api/telemetry` trả 429 là phản hồi rate
limit của telemetry, không phải lỗi tư thế; chưa có bằng chứng quy lỗi cho pose.

`lib/ai/pose-shadow.ts` là harness tổng quát độc lập với UI; nó không chạy trong
vòng camera. `app/pose-client.ts` là đường shadow thực tế khi bật cờ. Test với
tọa độ khớp xương tự tạo kiểm tra logic hình học, timeout, sự kiện cũ và tách
track. Test đó **không** là benchmark CCTV. Mô tả POLAR trong
`lib/ai/pose-posture.ts` là ảnh stock mắt ngang, không thay thế CCTV.

Trước khi cân nhắc ứng viên cần footage được phép dùng từ đúng camera triển
khai, nhãn độc lập cho ngồi, đứng, cúi, chuyển tư thế, người bị che/cắt, người
xa và `unknown`; nhiều người giao cắt và mất dấu; ngày/đêm, góc trên cao và
camera gián đoạn. Chia theo video/buổi quay trước khi đánh giá, có tập cảnh
bình thường nhiều giờ để đo false alarm/giờ. Đo confusion matrix theo từng
nhóm, coverage của `unknown`, ID switch, thời gian p50/p95, CPU, bộ nhớ và FPS
production trên thiết bị thật. Chỉ dùng nhãn ground truth để gọi bất kỳ số nào
là accuracy. Workstream dữ liệu/model/ngưỡng vẫn tạm dừng theo
`PROJECT_STATUS.md` cho đến khi người dùng cho phép tiếp tục sau khi có VPS.

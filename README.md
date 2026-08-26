# VisionAI

Ứng dụng nhận diện hành vi thời gian thực trong trình duyệt, gồm phát hiện tư thế, điện thoại và dấu hiệu nguy hiểm.

## Chạy dự án

```bash
pnpm install
pnpm dev
```

Ứng dụng cần các biến môi trường `VISIONAI_PASSWORD_HASH` và `VISIONAI_SESSION_SECRET`. Các tệp model ONNX được đặt trong `public/models/` theo `public/models/manifest.json`.

## Bằng chứng sự cố và báo động tức thời

Mỗi cảnh báo lưu kèm một ảnh chụp khung hình cùng khung nhận diện AI (đã thu nhỏ,
mã hóa JPEG) trong lịch sử của trình duyệt. Bấm vào một mục có ảnh trong "Lịch sử
cảnh báo" để xem lại toàn cảnh sự cố. Ảnh chỉ lưu cho khoảng chục cảnh báo gần nhất
để tránh vượt hạn mức `localStorage`; các mục cũ hơn vẫn giữ nhãn và giờ nhưng mất ảnh.

Muốn nhận báo động ngay trên điện thoại khi hệ thống xác nhận mức "nguy hiểm", cấu
hình hai biến sau (bỏ trống để tắt tính năng, ứng dụng vẫn chạy bình thường):

```bash
TELEGRAM_BOT_TOKEN=...   # lấy từ @BotFather
TELEGRAM_CHAT_ID=...     # id của người/nhóm sẽ nhận cảnh báo
```

Cảnh báo được gửi kèm ảnh bằng chứng qua `sendPhoto`, có giới hạn tốc độ gửi phía
máy chủ để một tab lỗi không thể spam bot.

## Ứng dụng Windows (Camera Core RTSP / ONVIF)

Trình duyệt không phát được RTSP, nên camera của các hãng ngoài Imou chỉ dùng
được qua bản desktop. Bản này bọc đúng giao diện web ở trên bằng Electron và
thêm một tiến trình nền đọc RTSP bằng FFmpeg, đẩy fragmented MP4 thẳng vào thẻ
video. Không qua máy chủ, không phân đoạn HLS, nên độ trễ chỉ còn bằng khoảng
cách giữa hai khung hình khóa của camera thay vì hàng chục giây.

`electron/` là package riêng để Vercel không phải tải Electron và FFmpeg.
Ứng dụng đã đóng gói tải giao diện tin cậy từ `https://visionai-vn.vercel.app`,
nhưng Camera Core và AI xử lý RTSP/ONVIF vẫn chạy tại máy tính.

```bash
cd electron
pnpm install
```

Chạy thử cần hai cửa sổ lệnh. Cửa sổ thứ nhất chạy giao diện:

```bash
pnpm dev
```

Cửa sổ thứ hai mở ứng dụng, nó sẽ nạp giao diện từ `http://localhost:3000`:

```bash
cd electron && npm run dev
```

Trong ứng dụng chọn **Loại nguồn → Camera RTSP · mọi hãng** rồi dùng một trong
hai cách:

1. Nhấn **Quét ONVIF**, chọn camera tìm được và nhập tài khoản của camera.
   Ứng dụng tự lấy URL luồng nên không phụ thuộc đường dẫn riêng của hãng.
2. Nếu camera không hỗ trợ ONVIF, nhập URL RTSP thủ công, ví dụ
   `rtsp://user:matkhau@192.168.1.50:554/stream1`.

Mỗi camera được kiểm tra bằng FFmpeg trước khi lưu. Luồng H.265 được phát hiện
và tự bật chuyển mã sang H.264 cho Chromium.

Danh sách camera lưu tại `cameras.json` trong thư mục dữ liệu người dùng. URL
và mật khẩu được mã hóa bằng kho bảo mật của Windows; giao diện web chỉ nhìn
thấy địa chỉ đã bỏ tài khoản/mật khẩu.

Kiểm thử tiến trình chính — kho camera, mã hóa mật khẩu, thông báo lỗi và bộ
cờ FFmpeg. Phải chạy dưới Electron chứ không phải Node thuần, vì kho camera
dùng `safeStorage` của Electron:

```bash
cd electron && pnpm run selftest
```

Kiểm tra môi trường và tạo bộ cài Windows:

```bash
cd electron
pnpm run doctor
pnpm run pack
```

Bộ cài được tạo tại `electron/release/VisionAI-Setup-0.2.0.exe`.

Muốn giảm độ trễ thêm thì đặt khoảng khung hình khóa (GOP / I-frame interval)
của camera về 1 giây trong trang cấu hình của nó.


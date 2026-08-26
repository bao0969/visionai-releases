# VisionAI

Ứng dụng nhận diện hành vi thời gian thực trong trình duyệt, gồm phát hiện tư thế, điện thoại và dấu hiệu nguy hiểm.

## Chạy dự án

```bash
pnpm install
pnpm dev
```

Ứng dụng cần các biến môi trường `VISIONAI_PASSWORD_HASH` và `VISIONAI_SESSION_SECRET`. Các tệp model ONNX được đặt trong `public/models/` theo `public/models/manifest.json`.

## Ứng dụng máy tính (camera RTSP mọi hãng)

Trình duyệt không phát được RTSP, nên camera của các hãng ngoài Imou chỉ dùng
được qua bản desktop. Bản này bọc đúng giao diện web ở trên bằng Electron và
thêm một tiến trình nền đọc RTSP bằng FFmpeg, đẩy fragmented MP4 thẳng vào thẻ
video. Không qua máy chủ, không phân đoạn HLS, nên độ trễ chỉ còn bằng khoảng
cách giữa hai khung hình khóa của camera thay vì hàng chục giây.

`electron/` là một package riêng, **không** nằm trong lần `pnpm install` ở gốc.
Chủ ý như vậy: `ffmpeg-static` tải về một binary khoảng 80MB mà bản web trên
Vercel không bao giờ cần đến.

```bash
cd electron && npm install
```

Chạy thử cần hai cửa sổ lệnh. Cửa sổ thứ nhất chạy giao diện:

```bash
pnpm dev
```

Cửa sổ thứ hai mở ứng dụng, nó sẽ nạp giao diện từ `http://localhost:3000`:

```bash
cd electron && npm run dev
```

Trong ứng dụng chọn **Loại nguồn → Camera RTSP · mọi hãng**, thêm camera bằng
địa chỉ dạng `rtsp://user:matkhau@192.168.1.50:554/stream1`. Địa chỉ này khác
nhau theo từng hãng, tra theo model camera. Camera dùng H.265 phải bật ô
"chuyển mã" vì Chromium không giải mã được HEVC.

Danh sách camera lưu tại `cameras.json` trong thư mục dữ liệu người dùng của
ứng dụng. Tệp này chứa mật khẩu camera nên không được đồng bộ đi đâu.

Muốn giảm độ trễ thêm thì đặt khoảng khung hình khóa (GOP / I-frame interval)
của camera về 1 giây trong trang cấu hình của nó.


# VisionAI — checkpoint công việc

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](./measurement-status.md).

Cập nhật: 26/08/2026 09:25 (Asia/Bangkok)

## Mục tiêu đang làm

Chuyển VisionAI từ web-only thành hệ thống dễ gắn nhiều camera khác hãng. Kiến trúc được chọn là giao diện web/AI hiện có + ứng dụng Windows có Camera Core chạy cục bộ. Camera không bị ghi cứng theo model hay serial.

## Đã hoàn thành

- Tận dụng giao diện VisionAI và toàn bộ luồng AI ONNX hiện có.
- Tạo ứng dụng Windows Electron, bản đóng gói không còn trỏ về `localhost`; production dùng `https://visionai-vn.vercel.app`.
- Hỗ trợ camera RTSP của mọi hãng nếu có URL RTSP.
- Thêm quét camera ONVIF trong LAN. Với camera chuẩn ONVIF Profile S/T, ứng dụng tự lấy URL RTSP sau khi người dùng chọn camera và nhập tài khoản.
- Thêm Camera Core dùng FFmpeg/TCP để đọc camera cục bộ và chuyển fragmented MP4 cho giao diện.
- Kiểm tra một khung hình trước khi lưu camera để phát hiện sai IP, sai mật khẩu hoặc camera không phản hồi.
- Tự nhận biết H.265 và bật chuyển mã H.265 → H.264 khi Chromium không phát trực tiếp được.
- Không trả URL chứa mật khẩu về giao diện web. URL/mật khẩu camera được mã hóa bằng kho bảo mật Windows.
- Chặn điều hướng, popup, quyền và IPC không tin cậy trong Electron; bật context isolation và sandbox.
- Vẫn giữ nguồn Webcam và Imou Cloud để dùng song song.
- Sửa nội dung riêng tư cho đúng: RTSP/ONVIF chạy cục bộ; Imou Cloud vẫn đi qua hạ tầng Imou; AI chạy trên thiết bị.
- Cập nhật hướng dẫn trong `README.md`.
- Commit chính: `bc0a41e feat: ship secure multi-camera Windows app`.
- Bản vá web build: `4df2156 fix: keep the desktop package out of the web build`.
- Smoke-test bản đóng gói: `2833c17 test: verify packaged desktop against production`.
- Đã tạo bộ cài `VisionAI-Setup-0.2.0.exe` (133,291,844 byte).
- SHA-256 bộ cài mới nhất: `319DB448B998DC22B51C803227C4487BE0CFCF8C985C5A4EBA30CE4F6BED850F`.

## Đã kiểm tra

- Web unit tests: 37/37 đạt.
- ESLint: đạt.
- Next.js production build tại máy: đạt.
- Electron TypeScript compile: đạt.
- Electron NSIS packaging: đạt.
- Doctor trên chính bản đóng gói: đạt; production URL đúng, FFmpeg có trong gói, Windows encryption sẵn sàng.
- Smoke-test trên chính `VisionAI.exe`: đạt; preload bridge có mặt, API danh sách camera hoạt động và giao diện production mới đã tải.
- Vercel deployment `4df2156`: Ready; domain `visionai-vn.vercel.app` đã trả nội dung mới.
- Vercel deployment cuối `2833c17`: Ready (22 giây, Production).
- Đã cài VisionAI 0.2.0 vào `C:\Users\DP-IT\AppData\Local\Programs\VisionAI`.
- Đã tạo shortcut `VisionAI.lnk` trên Desktop và Start Menu.
- Doctor và smoke-test trên đúng bản đã cài: đều đạt, mã thoát 0.
- Quét ONVIF trên mạng hiện tại: không thấy thiết bị. Máy có IP `172.16.19.109` và bảng ARP chỉ thấy gateway `172.16.19.254`.

## Đang làm

- Phần mềm và deployment đã hoàn tất. Việc còn lại để thấy hình thật là đưa camera và laptop vào cùng LAN có cho phép các thiết bị nhìn thấy nhau, sau đó bật ONVIF/RTSP trên camera.

## Còn phải làm

1. Để kết nối Imou IPC-S42FP-D trực tiếp: cho laptop và camera vào cùng LAN không chặn client-to-client; bật ONVIF/LAN Live Protocol trong cấu hình camera nếu firmware có tùy chọn này.
2. Mở shortcut VisionAI trên Desktop, đăng nhập rồi chọn `Camera RTSP · mọi hãng` → `Quét ONVIF`.
3. Chọn camera → nhập tài khoản/mật khẩu của camera → thêm → kiểm tra → bật camera.
4. Nếu Imou không xuất hiện khi quét, lấy IP camera từ router và nhập RTSP thủ công; cần xác nhận RTSP/LAN đã được bật trên camera.

## Rủi ro/chặn hiện tại

- Không thể kiểm tra hình thật của camera Imou từ mạng hiện tại vì camera không xuất hiện trên LAN. Đây là điều kiện mạng/thiết bị, không phải lỗi đóng gói ứng dụng.
- Ứng dụng Windows chưa có chứng thư code-signing thương mại, nên Windows SmartScreen có thể cảnh báo khi cài lần đầu.
- Codex không có API đọc phần trăm hạn mức gói ChatGPT/Codex. File này phải được cập nhật theo checkpoint của công việc, không thể kích hoạt chính xác theo mốc 20% quota tài khoản.

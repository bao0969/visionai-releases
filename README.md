# VisionAI

Repo công khai này giữ nguyên mã commit của lịch sử phát triển VisionAI. Có thể
đối chiếu thiết kế, kết quả thử nghiệm và thay đổi mã qua lịch sử Git và các
tệp trong `docs/` và `reports/`. Các nhánh nghiên cứu lưu những mốc thử nghiệm
riêng. Kết quả benchmark ghi theo phạm vi từng báo cáo.

## Giấy phép

Mã VisionAI thuộc quyền của chủ dự án được cấp phép theo [AGPL-3.0](LICENSE).
Model, thư viện và tài liệu của bên thứ ba áp dụng giấy phép và điều khoản của
tác giả tương ứng. Xem `public/models/*/ATTRIBUTION.md` và các hồ sơ nguồn dữ liệu.

## Cập nhật Windows Desktop

Workflow `release` kiểm tra mỗi lần cập nhật `main`, đóng gói bộ cài Windows
có giao diện cục bộ và phát hành qua GitHub Releases khi chứng thư ký đã được
cấu hình. Bản cài phát hành tải bản mới đã xác minh chữ ký ở nền và cài khi đóng
ứng dụng. Bản cài thử nghiệm 0.2.22 cần được nâng cấp một lần bằng bộ cài đã ký.

Actions dùng `WINDOWS_CERTIFICATE` và `WINDOWS_CERTIFICATE_PASSWORD` để ký.
Biến `WINDOWS_PUBLISHER_NAME` phải khớp tên của chứng thư nếu tên khác `VisionAI`.

Ứng dụng điện thoại Android/iOS để xem camera và điều khiển ONVIF PTZ bằng
giọng nói nằm tại [mobile/README.md](mobile/README.md). Gateway HTTPS trong
Electron tắt mặc định và cần cấu hình riêng trước khi dùng.

Ứng dụng nhận diện hành vi thời gian thực trong trình duyệt, gồm phát hiện người,
điện thoại và dao.

## Model và hành vi thực sự khả dụng

**Thử đánh nhau / té ngã (01/11/2026):** bản chính có mục **Thử nhận diện hành động**
ngay dưới hàng điều khiển camera, mặc định bật. Bật camera để xem kết quả thử,
điểm mô hình và số lần phát hiện. Đây là model khung xương được train lại, chưa
gửi cảnh báo tự động. Hướng dẫn và giới hạn: [docs/action-camera-trial.md](docs/action-camera-trial.md).

Đây là trạng thái hiện tại, đọc từ `public/models/manifest.json` và các tệp thật
trong `public/models/`. `lib/ai/model-registry.ts` quyết định model nào được tải
dựa trên manifest, nên một model không có trong bản build sẽ **không** bị gọi tải
rồi báo "chưa tải được" — hai trạng thái đó được phân biệt rõ.

| Model | Tệp | Trạng thái | Dùng cho |
| --- | --- | --- | --- |
| `phone`, `posture` | `public/models/coco/model.onnx` | Có, đã khai báo SHA-256 | Người (COCO class 0) và điện thoại (class 67). Một lần `session.run`, decode riêng từng nhánh với ngưỡng/allowlist riêng. |
| `knife` | `public/models/knife/model.onnx` | Có, đã khai báo SHA-256 | Dao. Chỉ benchmark trên ảnh stock, **chưa đo trên camera thật**. |
| `phoneFallback` | không có | Không có trong bản build | Nhánh điện thoại cận cảnh, vì vậy không khả dụng. |
| `weapon` (9 lớp) | không có | Không có trong bản build | Đấm / tát / bạo lực / cầm vũ khí — fail-closed qua `lib/ai/behavior-capabilities.ts`. |

Hành vi có thể phát ra cảnh báo, và chỉ những hành vi này
(`BehaviorKind` trong `lib/ai/decision-engine.ts`): `camera_quality`,
`knife_holder`, `intrusion`, `sitting_phone`, `crowd`.

Tư thế là heuristic tỉ lệ khung bao cộng bỏ phiếu theo track, **không phải** bộ
phân loại pose. Khung người quá hẹp so với khung hình được báo `unknown` thay vì
đoán "ngồi". "Người đang cầm" là hình học khung bao (`held_candidate`), không phải
nhận dạng bàn tay; `visible_only` / `near_person` / `held_candidate` là ba phát
biểu khác nhau và không được dùng lẫn.

Chưa có số đo độ chính xác nào trên camera thật. Xem
[docs/measurement-status.md](docs/measurement-status.md) để biết cần dữ liệu gì và
đo bằng công cụ nào.

## Chạy dự án

```bash
pnpm install
pnpm dev
```

Ứng dụng cần các biến môi trường `VISIONAI_PASSWORD_HASH` và `VISIONAI_SESSION_SECRET`. Các tệp model ONNX được đặt trong `public/models/` theo `public/models/manifest.json`.

## Kiểm thử

```bash
pnpm run test:web
python -m pytest tests -q
npx tsc --noEmit
pnpm run lint
pnpm run build:vercel
```

Kiểm thử tiến trình chính của bản desktop cần Electron, xem phần cuối tài liệu
này. Type-check cho test của `electron/` chạy riêng:

```bash
cd electron && pnpm run typecheck:tests
```

## Đo độ chính xác

Hai công cụ, hai phạm vi khác nhau, và cả hai đều từ chối công bố số khi thiếu
bằng chứng:

```bash
# Chấm điểm detector trên golden set đã review.
python training/evaluate_golden_cctv.py \
  --manifest datasets/golden-cctv/manifest.jsonl \
  --split final_test \
  --model public/models/knife/model.onnx \
  --training-corpus datasets/yolo-knife/images \
  --report reports/golden-cctv-evaluation.json

# Chấm điểm hành vi: chạy lại clip qua đúng lõi quyết định của production.
python training/offline_coco_adapter.py \
  --manifest datasets/golden-cctv/manifest.jsonl \
  --out reports/manifest-with-predictions.jsonl \
  --detections-out reports/detections.jsonl
pnpm run benchmark:replay -- \
  --detections reports/detections.jsonl \
  --truth datasets/golden-cctv/events.json \
  --out reports/replay-benchmark.json
```

Trạng thái báo cáo là `BENCHMARKED` / `DATA_GAP` / `LEAKED` / `UNVERIFIED`, và chỉ
`BENCHMARKED` đặt `promotable: true`. Thiếu media, thiếu model để gắn số đo, thiếu
thư mục corpus huấn luyện để đối chiếu, hoặc không ghi `prediction_status` đều là
`UNVERIFIED` — "chưa kiểm tra được" khác với "đã kiểm tra và sạch".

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
MESSENGER_PAGE_ACCESS_TOKEN=...  # (tuỳ chọn) token của Facebook Page gửi cảnh báo qua Messenger
MESSENGER_APP_SECRET=...         # App Secret của app Meta (kiểm chữ ký webhook)
MESSENGER_VERIFY_TOKEN=...       # chuỗi tự đặt khi khai báo webhook; xem docs/messenger-setup.md để ghép nối từ dashboard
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

Bộ cài được tạo tại `electron/release/VisionAI-Setup-<phiên bản>.exe`.

Để đóng gói cả giao diện, model và máy chủ cục bộ vào bộ cài Windows x64,
cài các thư viện ở thư mục gốc và `electron/`, dùng Node.js 24 rồi chạy
`pnpm --dir electron run pack:local`. Cài file `VisionAI-Desktop-Setup-*.exe`
và mở VisionAI từ lối tắt Desktop. Ứng dụng dùng phiên Windows hiện tại
để mở dashboard. Cơ sở dữ liệu và cấu hình nằm trong hồ sơ người dùng.
Các tích hợp Imou Cloud, Telegram, Zalo, Messenger, giọng nói và Mobile Gateway được cấu hình
qua **VisionAI → Mở thư mục cấu hình → desktop.env**.

Để nhận cảnh báo trên Zalo Desktop hoặc điện thoại, tạo bot trong
[Zalo Bot Manager](https://docs.zaloplatforms.com/docs/BOT/create_bot) và thêm
`ZALO_BOT_TOKEN=<token>` vào `desktop.env`. Chọn **VisionAI → Ghép bot Zalo**,
nhắn mã hiển thị cho bot bằng Zalo cá nhân và chọn **Tìm cuộc trò chuyện**.
Mở lại VisionAI để dùng Zalo làm kênh cảnh báo. Zalo nhận tin nhắn văn bản và
ảnh bằng chứng vẫn hiển thị trong lịch sử cảnh báo. Với bản web, cấu hình
`VISIONAI_ALERT_PROVIDER=zalo`, `ZALO_BOT_TOKEN` và `ZALO_CHAT_ID` trên máy chủ.

Kết nối Facebook Page với một ứng dụng Meta có quyền `pages_messaging`, rồi dùng
Messenger cá nhân nhắn vào Page. Điền `MESSENGER_PAGE_ID`,
`MESSENGER_PAGE_ACCESS_TOKEN` và `MESSENGER_RECIPIENT_PSID` vào `desktop.env`.
PSID là ID người gửi tin nhắn mà Meta cung cấp cho Page trong
[webhook Messenger](https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks/webhook-events/messages),
hoặc ID người tham gia mà quản trị viên có thể tra qua
[Conversations API](https://developers.facebook.com/docs/graph-api/reference/page/conversations/)
với quyền phù hợp. Trong VisionAI Desktop, chọn **VisionAI → Thiết lập Messenger**,
gửi tin thử rồi chọn **Dùng Messenger** sau khi tin đến. Bản web chọn
`VISIONAI_ALERT_PROVIDER=messenger` và đặt ba giá trị trên ở máy chủ.
Tin nhắn thông thường chỉ gửi được trong vòng 24 giờ kể từ lần người nhận nhắn cho Page.

Khi dùng Messenger trên VisionAI Desktop, cảnh báo cầm dao, ngồi cầm điện thoại
và nghi té ngã gửi ảnh trực tiếp vào cuộc trò chuyện. Té ngã dùng mô hình thử
nghiệm và cần bật mục **Thử nhận diện hành động**. Khi cấu hình Twilio Voice,
lần báo đầu tiên của một sự kiện cầm dao hoặc nghi té ngã gọi đến điện thoại.
Điền `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`,
`VISIONAI_CALL_FROM` và `VISIONAI_CALL_TO` trong `desktop.env` rồi mở lại ứng dụng.
Hai số điện thoại dùng định dạng E.164. Dùng số Twilio quốc tế để gọi đến Việt Nam.
Mỗi sự kiện chỉ yêu cầu một cuộc gọi và hệ thống giới hạn hai cuộc gọi mỗi phút.

Muốn giảm độ trễ thêm thì đặt khoảng khung hình khóa (GOP / I-frame interval)
của camera về 1 giây trong trang cấu hình của nó.


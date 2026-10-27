# Tối ưu và chuẩn bị triển khai — 27/10/2026

Repo: `C:\Users\DP-IT\Downloads\du-an`, nhánh `main`, tích hợp trên `6fea0fd`
(giữ hai commit dữ liệu công khai được thêm trong lúc rà soát). Chủ dự án đã cho phép
Codex và Claude sửa, tối ưu và deploy production, không cần hỏi lại.

## Phối hợp và thay đổi

Hai phiên Claude Opus 5.5 thực đã đọc mã, đề xuất sửa, trực tiếp sửa desktop và
truy vấn dữ liệu, rồi duyệt lại các phần tích hợp:

- `05331200-51d9-4154-ba9a-abdf71ebfbf7`: dữ liệu, bảo mật, truy vấn và thông báo.
- `bab1d8a1-6934-4fcf-9016-f19315744160`: vòng đời camera, desktop và hiệu năng.

Codex tái hiện, hoàn thiện, kiểm tra và chịu trách nhiệm triển khai. Các lần đọc
của Claude có phạm vi cụ thể; báo cáo cuối không phát hiện blocker trong phần đã
đọc, không phải chứng nhận mọi dòng mã hoặc mọi thiết bị đều an toàn.

Các lỗi chính đã sửa tiếp sau bản audit `83711ea`:

- Lượt mở camera cũ bị hủy không còn dừng player/FFmpeg/watchdog của lượt mới.
  RTSP cho phép Stop ngay khi đang chờ khung đầu, trước khi promise khởi động
  hoàn tất. Mọi await trong khởi động đều kiểm tra generation trước cập nhật.
- ID/tên camera lấy từ track thực đã mở, kể cả camera thay thế tạm thời; không
  dùng lựa chọn cũ trong closure để ghi bằng chứng cho cả phiên.
- FFmpeg dừng khi trang desktop reload/chuyển document hoặc renderer chết.
  Điều hướng cùng document giữ phiên đang phát.
- Push nguy hiểm bắt đầu ngay tại thời điểm xác nhận, không chờ hàng đợi ghi
  cảnh báo trước đó; vẫn dùng cùng idempotency key và tổng hợp vào báo cáo gửi.
  PATCH feedback và DELETE lịch sử có deadline để không khóa hàng đợi mãi.
- HLS native dùng chung gia hạn ticket và phục hồi có generation guard như
  hls.js. Chỉ nhận khung đã giải mã mới reset ngân sách phục hồi, không reset
  chỉ vì đọc được metadata. Chưa xác minh trên iPhone thật.
- Bộ dò dao có watchdog tải model 5 phút, khung 30 giây và đủ hai lần restart
  có cooldown; Stop hủy mọi timer. Bitmap của transport đã thay không được gửi
  vào transport mới. Quy tắc độ mới bằng chứng 1,5 giây giữ nguyên.
- Truy vấn voice trả lỗi cố định và ghi chi tiết đã che secrets; tìm kiếm không
  ghi nội dung truy vấn hoặc vị trí/đặc điểm trong log vận hành.
- Ingest Wi-Fi không giữ entry bộ nhớ cho từng IP gửi thành công; index
  updated_at giúp dọn lịch sử thông báo. Không giảm kiểm tra xác thực/rate limit.
- Export JSONL trì hoãn thu hồi object URL để tránh hủy download trên WebKit.

## Tối ưu có bằng chứng

| Đường xử lý | Trước | Sau | Bằng chứng |
| --- | --- | --- | --- |
| 100 lượt ghi/đọc telemetry | 401 lần gọi adapter, 201 batch DDL | 201 lần gọi, 1 batch DDL | SQLite tạm qua adapter đếm lệnh; đồng thời/lỗi/thử lại/adapter mới có test. Đây không phải số đo độ trễ mạng production. |
| Tìm kiếm trả 5 ảnh trong pool 100 | Đọc 100 × 20 KB ảnh | Đọc 5 × 20 KB | Test mock Turso chạy SQL thật trên SQLite, đếm bytes trả từ DB; pool lọc vị trí cũng không tải ảnh thừa. |
| Voice đếm 100 kết quả | Kèm ảnh không cần dùng | 0 byte snapshot | Test service và route; tìm kiếm ảnh vẫn có ảnh. |
| RTSP renderer | Copy IPC rồi copy thêm khi append | Giữ một copy IPC, buffer toàn phần append trực tiếp | Test buffer toàn phần, view có offset, shared buffer, sửa mảng nguồn và session cũ. MSE vẫn có copy nội bộ. |
| Wi-Fi monitor UI | Poll khi ẩn và có thể chồng request | Tạm dừng poll UI khi ẩn; một request có deadline 15 s; refresh mới sau mutation | Test single-flight, lỗi rồi phục hồi và coalescing mutation. Poll live dùng cho camera fusion và monitoring trên server giữ nguyên. |
| FPS UI | setState mỗi chu kỳ | Công bố mỗi giây | Quyết định nhận diện/cảnh báo vẫn cập nhật theo từng khung. |

Hai lượt đọc để tối ưu tìm kiếm không được ghép ảnh mới với nhãn cũ: tải ảnh
cuối cùng lấy toàn bộ metadata tương ứng từ cùng một hàng SQL. Test thay frame
giữa ranking và hydration kiểm tra điều này. Thứ tự ranking giữ như ban đầu;
lọc thời gian được kiểm tra lại sau hydration.

## Kiểm tra local

- 1.292 test web qua; compile/typecheck web và desktop qua.
- Lint toàn repo qua; warning ref cleanup được sửa và lint lại hai file client.
- Next build, Vinext build và 9 kiểm tra HTTP E2E qua.
- Electron thật: 20/20 selftest, gồm camera store mã hóa, FFmpeg tổng hợp và
  điều hướng cửa sổ localhost thật: hash giữ child, reload dừng child.
- Mobile: 3 test, typecheck, export JavaScript Android và iOS qua. Test schema
  plugin/MCP thật của Expo CLI kiểm tra tương thích Zod được vá.
- Mobile audit: 0 vulnerability sau node-forge 1.4.1 và Expo CLI Zod 4.6.7;
  bổ sung mobile audit vào CI. Không hạ Expo hoặc thêm ignore advisory.
- Python đã chạy lại trên nền mới: 381 test/82 subtest qua; Ruff toàn repo qua.
  CI sẽ kiểm tra lại trên commit được push.
- Chromium headless, camera giả 1280×720: đăng nhập bằng tài khoản thử,
  tải model thật, chạy 8 giây, Stop giải phóng video, viewport 390 px không
  tràn ngang, session API 200 và không có page error. Không dùng hình người dùng.

Bằng chứng lệnh, ảnh và báo cáo Claude nằm trong workspace riêng:
`C:\Users\DP-IT\Documents\ChatGPT\New project 3\reports\optimize-deploy-20261027`.

## Mục tiêu phát hành và giới hạn

Production: `https://visionai-vn.vercel.app`, project `visionai`,
`prj_ke6ALmjvugJHZQyx0ES34d63W24H`, team `team_WJduGoPjuqxF2c21IH0OYr0u`.
Vercel CLI đã xác nhận đúng owner/project. Connector app trả 403 scope, nên dùng
CLI và Git integration hiện có. Biên nhận commit/deployment, CI và HTTP live sẽ
được lưu trong workspace bằng chứng sau khi triển khai; không suy luận deploy
thành công chỉ từ build local hay từ một lần push.

Desktop lên 0.2.3. Compile và selftest local qua, nhưng NSIS local lỗi
`spawn UNKNOWN` khi chạy bước tạo uninstaller, nên file .exe đang dở không phải
installer đã được xác minh. Workflow Electron Windows hiện có sẽ tạo artifact
kiểm tra cùng checksum trên runner sạch. Chưa phát hành signed update và không
tắt kiểm tra publisher của updater. Cần chứng thư hợp lệ để phát hành cập nhật ký số.

Firmware HTTPS đã sửa ở audit trước: máy local bị Application Control chặn
compiler con, nhưng [workflow firmware](https://github.com/bao0969/du-an/actions/runs/40466430843)
đã qua trên `6fea0fd` với đúng nguồn firmware hiện tại. Lượt tối ưu này không đổi
firmware; không flash bo qua việc deploy website.

Giữ nguyên exception build-only `http-cache-semantics` chưa có bản vá, như báo
cáo audit trước. Không thay model/ngưỡng hoặc tuyên bố độ chính xác camera thật;
chưa thử iPhone, RTSP/ONVIF thực hoặc board đã flash. Không đưa secrets vào client,
không chạy training và không đụng thay đổi `.gitignore`/log Wi-Fi có sẵn của chủ dự án.

Nguồn advisory:
[Zod](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5),
[node-forge](https://github.com/advisories/GHSA-86w9-cpqp-85rv),
[node-forge 1.4.1](https://github.com/digitalbazaar/forge/releases/tag/v1.4.1).

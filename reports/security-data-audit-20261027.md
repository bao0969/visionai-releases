# Rà soát bảo mật và dữ liệu — 27/10/2026

Repo được sửa: `C:\Users\DP-IT\Downloads\du-an`, nhánh `main`, trên nền
`d46e7a4` / remote `b9e6ab7`. Đây là bản sửa local, chưa triển khai production.

## Phối hợp với Claude thực

Claude Code đã thực hiện ba cuộc rà soát độc lập bằng cách đọc mã:

- Web/API: `04ba3f82-15c2-4d0d-ac29-7ea332e09b68`.
- Electron/mobile/firmware: `b2df83a4-ef5c-458b-a770-a4478d9edeb1`.
- Dữ liệu/training: `66847e27-adf1-485a-8e05-46bc1e9e19af`.

Claude đã bắt đầu sửa web, desktop và session hóa dữ liệu, rồi hết hạn mức lúc
đang thực hiện. Codex kiểm tra các thay đổi đã ghi, hoàn thiện phần còn lại,
thêm kiểm thử tái hiện và chạy xác minh. Không coi các phiên sửa bị ngắt là một
lần Claude duyệt lại toàn bộ bản cuối. Ba báo cáo gốc có ghi phạm vi đã đọc và
phần chưa đọc; đây là rà soát mã theo rủi ro và kiểm thử, không phải chứng nhận
mọi dòng trong repo hoặc mọi thiết bị đều an toàn.

Báo cáo gốc, log công cụ và bằng chứng kiểm thử nằm tại
`C:\Users\DP-IT\Documents\ChatGPT\New project 3\reports\full-audit-20261027`.

## Các lỗi đã sửa

| Nhóm | Lỗi và hành vi sau sửa |
| --- | --- |
| Phụ thuộc | Electron đóng gói dùng 44.9.3, vượt bản vá 44.9.1 của GHSA-jr5w-w6x2-84p9; fast-uri được nâng bằng override giới hạn phạm vi phiên bản lỗi. Desktop lên 0.2.2. |
| Đăng nhập | IPv6 cùng /64 dùng chung ngân sách thử mật khẩu; dạng IPv4-mapped và IPv4 không còn hai ngân sách riêng. Không thêm khóa toàn hệ thống cho phép kẻ ngoài cố tình khóa mọi người. |
| Body API | Đọc JSON theo luồng với giới hạn byte thực; thiếu hoặc khai gian Content-Length không vượt được giới hạn. Từ chối UTF-8/JSON hỏng và null/mảng/primitive ở API yêu cầu object. Auth và same-origin vẫn kiểm tra trước khi đọc. |
| Proxy/CSRF | Matcher chỉ miễn đúng trang/route công khai, không miễn đường dẫn chỉ trùng tiền tố; tương thích cả Next và Vinext. Hai POST voice còn thiếu đã kiểm tra same-origin. |
| Imou media | Có timeout và danh sách MIME nhị phân cho phép; HTML upstream thành octet-stream. Redirect và URL media vẫn được kiểm tra. |
| Khởi tạo DB | Bốn store alert/video/review/model không còn biến lỗi cấu hình hoặc khởi tạo DB từ xa thành danh sách rỗng thành công. Lần khởi tạo lỗi không bị cache vĩnh viễn. |
| Duyệt model | UPDATE so sánh trạng thái gốc; hai yêu cầu duyệt/từ chối cùng snapshot cho 200/409, không ghi đè quyết định cuối bằng hàng cũ. |
| Thông báo | Mỗi lượt gửi có owner ngẫu nhiên. Lượt cũ hết hạn không được xóa hoặc đánh dấu kết quả cho lượt tiếp quản; fallback cũng kiểm tra owner và settle đúng backend đã claim. Migration thêm cột giữ nguyên lịch sử gửi. |
| SQL tìm kiếm | JSON path thuộc tính trở thành tham số bind, không ghép tên key vào câu SQL. |
| RTSP/ONVIF | Kiểm tra RTSP/RTSPS trước khi gọi FFmpeg; whitelist giao thức ở các đầu vào. ONVIF không được đưa mật khẩu sang hostname khác với thiết bị đã chọn. |
| Kho camera | Chỉ ENOENT là kho trống; JSON rỗng/hỏng hoặc version lạ từ chối ghi. Giữ nguyên bản ghi mã hóa chưa giải mã được khi thêm/xóa camera khác; di trú v1 hỏng từ chối thay vì bỏ mẫu. Temp tạo độc quyền, fsync trước rename. |
| Quyền xem mobile | Xóa camera dừng và thu hồi HLS liên quan; mỗi lần đọc lại xác nhận camera còn được phép. |
| Lỗi PTZ | Kết quả lỗi trả về, ngoài exception, đều che thông tin đăng nhập camera/ONVIF. |
| Dataset theo cảnh | Nối các frame liên tiếp cùng camera thành session, không cắt cảnh ở biên 30 giây hoặc theo nhãn/track. Mẫu bị loại do trùng vẫn giữ vai trò nối cảnh. |
| Holdout và nhãn | Phiên bản đã công bố ghim train/val/test; dữ liệu mới nối hai tập cũ khác nhau bị từ chối. Nhãn được người duyệt sửa mới nhất thay bản base cùng sampleId; từ chối ID mâu thuẫn. |
| Xuất review | Export chuyên dụng đọc một snapshot đầy đủ, không bị cap 200 của UI. Manifest ghi loaded/available/complete; --limit chủ động được ghi rõ là partial. |
| Xuất phiên bản | mkdir độc quyền ngăn hai writer ghi đè; fsync records rồi công bố manifest cuối cùng. Kiểm tra hash các phiên bản cũ trước khi dựng tiếp; base được chỉ định mà mất/hỏng sẽ dừng. |
| Python split | Sắp thứ tự group trước shuffle, Random riêng; kết quả giống nhau giữa PYTHONHASHSEED. Giữ phân tập hợp lệ sẵn có trừ khi yêu cầu --reassign; ghi file nguyên tử. |
| Tải dữ liệu | SHA tin cậy mới được DONE; thiếu SHA là UNVERIFIED. Kiểm tra kích thước chính xác/hash trước thay file đích; resume kiểm Content-Range; hoàn tất .part đã đủ mà không vướng 416; state ghi nguyên tử và từ chối state hỏng. |
| Checkpoint/CI | Hai chỗ Wi-Fi HAR dùng weights_only=True. CI MediaPipe pin version 1 và SHA-256, giữ hash trong provenance artifact; không chạy training mới. |
| Firmware | Chỉ HTTPS cho cả ghép nối mới và NVS khôi phục; không tự theo redirect mang bearer token sang nơi khác. Có sửa nguồn nhưng chưa xác nhận biên dịch đích thành công, xem bên dưới. |

## Xác minh

- Bộ web/TypeScript: 1.265 test, không bỏ qua test; gồm hồi quy route thực,
  race duyệt model, DB init lỗi và CLI dựng ba phiên bản từ 250 mẫu rồi từ chối
  phiên bản bị sửa. Phần CLI chỉ dùng dữ liệu giả và SQLite tạm.
- Python: 371 test và 82 subtest qua; Ruff trên các file Python sửa qua.
- Typecheck web và desktop, lint toàn repo, Next build, Vinext build qua.
- HTTP E2E: 9 kiểm tra qua (login, auth, dashboard, diagnostics, logout).
- Desktop: 24 test Node qua; selftest trong Electron thật 19/19, gồm mã hóa
  Windows và FFmpeg thật với nguồn hình tổng hợp. Không dùng RTSP camera thật.
- Kiểm tra manifest: 6 mục, 4 model công bố và tài sản pose khớp.
- Secret guard qua; frozen lockfile install ở web và desktop qua.
- Audit web: không còn advisory. Audit desktop high gate qua theo exception có
  từ trước; còn một high bị ignore, không được diễn giải là zero vulnerability.
- Đã tạo NSIS local `electron/release/VisionAI-Setup-0.2.2.exe` bằng Electron
  44.9.3. SHA-256:
  `4c727fe2691e98e7b310cd862a6e3c513eeeae29bcf2c167e9fc8bd0fb06874f`.
  Authenticode: NotSigned; chưa cài, chưa phát hành.

Biên dịch firmware từ bản sao chỉ chứa sketch, không có wifi_secrets.h, bị
Windows Application Control chặn chương trình con (mã 4551). Không tắt hay né
chính sách này. Chưa thể ghi nhận firmware build pass, chưa flash bo. CI
firmware hiện có sẽ biên dịch release/debug khi thay đổi nguồn được đẩy lên.

Các bộ test cũ giả định được bỏ bản ghi camera hỏng đã được đổi để yêu cầu từ
chối và giữ nguyên bytes. Bộ selftest luôn kết thúc với đúng mã kiểm thử ngay
cả khi Chromium giữ khóa tệp tạm trên Windows. Yêu cầu xóa ba thư mục tạm
selftest bị bộ duyệt tự động chặn (`blocked by policy`); chúng được giữ lại.

## Giới hạn và việc còn cần xác minh khi phát hành

1. `http-cache-semantics <=4.2.0`, GHSA-ch52-4w7c-c8xp, chưa có bản vá upstream.
   Nó thuộc chuỗi công cụ build electron-builder → @electron/get → got →
   cacheable-request, không phải dependency runtime đóng gói. Giữ nguyên
   exception đã tồn tại, không thêm ignore mới; không dùng shared HTTP cache
   chứa dữ liệu người dùng trong quá trình build. Cần bỏ exception khi có vá.
2. Bản cài chưa ký số. Không tắt kiểm tra publisher của updater để ép cập nhật;
   app-update.yml vẫn yêu cầu VisionAI. Cập nhật tự động cần bản phát hành ký
   phù hợp; installer này để kiểm tra/cài thủ công khi chủ dự án chọn.
3. Chưa kiểm tra camera RTSP/RTSPS thật, ONVIF thật, iPhone thật hoặc bo đã flash.
   Whitelist FFmpeg cần smoke test trên thiết bị đích trước phát hành rộng.
4. Không có SHA đáng tin từ nguồn cho một số dataset cũ: chúng được đánh dấu
   UNVERIFIED, không tự tạo hash rồi coi là bằng chứng nguồn tin cậy. Dataset cũ
   đã rò holdout hoặc có pin mâu thuẫn sẽ bị chặn, cần xử lý nguồn dữ liệu rõ ràng.
5. Phiên đăng nhập hiện là token stateless cho operator dùng chung: logout xóa
   cookie của trình duyệt, không thu hồi mọi bản sao token; đổi session secret
   thu hồi toàn bộ. Không tự đổi mô hình tài khoản trong bản sửa này.
6. Luồng phục hồi board vẫn có budget ứng viên chung có thể bị spam gây chậm
   hiển thị; đây là lựa chọn availability đã được dự án ghi nhận. Không cho phép
   board tự ghép nối và không làm yếu xác thực ingest.
7. Telegram không có exactly-once giữa dịch vụ ngoài và DB: crash sau khi gửi
   nhưng trước khi ghi kết quả vẫn có thể trùng sau TTL. Owner fix loại lỗi
   settle của sender cũ; không khẳng định loại mọi trường hợp gửi trùng.
8. Chưa chạm DB production, đọc secrets/media riêng, chạy training, push Git,
   deploy website hay phát hành installer. Thay đổi .gitignore và log Wi-Fi có
   sẵn của chủ dự án được để nguyên ngoài commit.

## GitHub Actions hiện tại

Kiểm tra lại trên remote `b9e6ab7`: [verify qua](https://github.com/bao0969/du-an/actions/runs/40440307203),
[VisionAI CI lỗi](https://github.com/bao0969/du-an/actions/runs/40440307107)
ở Electron audit trước bản sửa này. Bản local sửa runtime advisory và high gate
đã qua, nhưng chưa có CI remote cho commit local; không gọi đó là CI xanh.

Nguồn advisory chính thức:
[Electron](https://github.com/advisories/GHSA-jr5w-w6x2-84p9),
[http-cache-semantics](https://github.com/advisories/GHSA-ch52-4w7c-c8xp).

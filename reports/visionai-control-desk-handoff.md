# VisionAI Control Desk — bàn giao (2026-10-27)

Thực hiện: Claude Code, một mình (không gọi Codex trong phiên này; không có phần nào "Codex đã làm").
Nguồn yêu cầu: `VISIONAI_MASTER_PROMPT_CLAUDE_CODEX.md` + `VISIONAI_CONTROL_DESK_UI_MOCKUP.html` của chủ dự án.

## Mốc Git

- HEAD ban đầu: `5da8ba3` (local `main`, hơn `origin/main` = `37f37d4` một commit tài liệu chưa push).
- CI trên `origin/main` `37f37d4`: `VisionAI CI` và `verify` đều **success** (2026-10-22). Các run Dependabot 2026-10-26 cũng success.
- Commit: `ff0c4c5` (code UI + sửa lỗi), commit tài liệu/ảnh ngay sau nó. **Chưa push** — chờ chủ dự án đồng ý.

## Đã sửa (P1 – vận hành)

| # | Lỗi | Mức | Tái hiện (trước) | Sửa |
|---|-----|-----|------------------|-----|
| 1 | "Nguy hiểm: **An toàn**" hiện khi chưa có camera nào chạy (all-clear giả) | Cao | Mở dashboard, chưa bật camera | `dangerState` khởi tạo bằng `unavailableBehaviorSummary()`; test chặn `useState('An toàn')` |
| 2 | Luồng đứng hình vẫn hiện pill "ĐANG CHẠY" | Cao | Video không có khung mới khi `running` | `app/monitor-status.ts`: 4 trạng thái `Chưa chạy / Đang chuẩn bị / Đang giám sát / Mất tín hiệu·Lỗi`; `feedStalled` lấy từ frame clock (`stale`/`unusable`) |
| 3 | Header ghi "Miễn phí · Xử lý riêng tư" cho mọi nguồn, kể cả Imou (đi qua cloud Imou) | Trung bình | Chọn nguồn Imou | Bỏ claim; chip "Nguồn: …" và mục "Nơi xử lý" nói rõ theo từng nguồn |
| 4 | Lịch sử cảnh báo nằm ngoài màn hình đầu | Cao (UX) | 1440×900: bắt đầu ở y≈2094; 320 px: y≈3172 | Chuyển vào cột phải: 1440: y≈535 (cùng màn hình với video); 320: y≈1264 |
| 5 | Nhãn "Lưu trên trình duyệt này" sai — lịch sử đọc từ `/api/alerts` (máy chủ) | Thấp | — | "Lưu trên máy chủ VisionAI"; mỗi cảnh báo hiện trạng thái `delivery` thật (Đã lưu / Đang lưu / Chưa lưu được · lỗi). Không ghi trạng thái Telegram vì bản ghi không có thông tin đó |
| 6 | Thẻ cảnh báo `role=button` không mở được bằng bàn phím | Trung bình (a11y) | Tab tới thẻ, Enter → không gì xảy ra | Enter/Space mở ảnh bằng chứng |
| 7 | Hộp ảnh bằng chứng: Esc không đóng, focus không vào hộp thoại | Trung bình (a11y) | Mở ảnh, nhấn Esc | Focus vào "Đóng", Esc đóng, focus trả về thẻ đã mở |
| 8 | Tiêu đề "Sẵn sàng giám sát" khi chưa có hình | Thấp | Trạng thái idle | "Camera chưa hoạt động · Chưa có hình ảnh nên chưa kết luận được an toàn hay bất thường." |
| 9 | (Phát sinh trong lúc làm, đã sửa trước khi giao) stage 16:9 cắt mất phần dưới video 4:3 và box ở mép dưới | Cao | Video 862×647 trong stage 862×485 | Track grid `minmax(0,100%)`; video/canvas cùng 862×485, letterbox đúng; test ghim |

Không đổi: decision engine, ngưỡng, model, freshness TTL, knife/pose runtime, Electron, API, auth, rate-limit, Turso fail-closed.

## P2 — giao diện Control Desk (code thật, đang chạy)

- Bảng màu chốt (`--bg #111719`, `--surface #1A2225`, `--elevated #202B2E`, `--border #344044`, chữ `#EDF1EE/#9AA9A8`, accent `#8FC8BD`, warning `#DAB16E`, danger `#DA756F`). Không gradient, glow, glassmorphism, shadow lớn, emoji trang trí (test ghim). Bo góc 6–12 px.
- Header ~64 px: logo V, "VisionAI · Control Desk", "Trung tâm giám sát", chip nguồn, chip trạng thái 4 mức, Đăng xuất. Bỏ hero "VISION AI TRÊN THIẾT BỊ".
- Desktop ≥1200: grid `minmax(0,1.8fr) / minmax(300px,1fr)`, tối đa 1520 px. Trái: "Camera trực tiếp" (video 16:9, overlay trạng thái, hàng chọn nguồn/thiết bị/**Bật–Dừng camera**, dải Model/Xử lý/Tốc độ). Phải: Tình trạng giám sát (5 dòng quan sát chính + "Nguy hiểm: không khả dụng…" + "Chẩn đoán kỹ thuật" thu gọn chứa đủ metric cũ) và **Cảnh báo gần đây** (8 mới nhất, ảnh, giờ monospace, mức độ, trạng thái lưu).
- Dưới: 2 mục `<details>` đóng mặc định — "Vùng giám sát" (IntrusionZonePanel) và "Năng lực nhận diện và chẩn đoán" (CapabilityRulesPanel, nơi xử lý, Chế độ ổn định, Wi-Fi panel khi bật cờ). RTSP/ONVIF (Desktop) là mục gập ngay dưới hàng điều khiển, tự mở khi chưa có camera nào.
- Tablet 769–1199: vẫn 2 cột, nút Bật/Dừng xuống dòng. Mobile ≤768: header tối giản, video → điều khiển → trạng thái → cảnh báo → mục gập; nút ≥44 px trên màn chạm; input 16 px (`pointer: coarse`); ≤480 các ô chọn xếp dọc. Không scroll ngang ở 320/390/768/1440 (đo `scrollWidth`).
- Trang đăng nhập cùng bảng màu; bỏ khẩu hiệu/emoji và claim "Lịch sử cảnh báo riêng tư".
- Component giữ nguyên props/callback; `AlertHistoryPanel` chỉ mount một lần (test ghim); video/canvas giữ `position: relative`, z-index 0/1, `object-fit: contain`, không `display:none` video.

## Kiểm thử (đã chạy trong worktree này)

| Lệnh | Kết quả |
|------|---------|
| `pnpm run test:web` (node scripts/run-web-tests.mjs) | **1206/1206 pass** (trước: 1194; +12 test mới) |
| `tsc --noEmit` | pass |
| ESLint (lệnh `pnpm run lint`) | pass |
| `scripts/check-secrets.mjs` | pass (800 file) |
| `next build` (`build:vercel`) | pass |
| `vinext build` (`build`) | pass |
| `scripts/smoke-e2e.mjs` | pass: login, redirect, invalid/valid login, session, stability-mode, dashboard, diagnostics, logout |
| Python `pytest tests`, Electron selftest | **Không chạy** — phiên này không sửa Python hay `electron/` |

Browser (Chromium qua chrome-devtools, `next dev` cục bộ, DB in-memory, mật khẩu thử ngẫu nhiên; camera giả = `captureStream` từ ảnh COCO val2017 `000000000139.jpg`, không dùng hình nhân viên):

- Bật camera → "Đang giám sát", WebGPU, 2–3/4 model, box người khớp đúng vị trí; video và canvas cùng khung (1440: 862×485; 390: 365×274).
- Dừng camera → "Chưa chạy", dao "Chưa quét", Nguy hiểm vẫn là "Không khả dụng…".
- Tạm dừng phần tử video → header "Mất tín hiệu" sau ~0,7 s, trở lại "Đang giám sát" khi có khung mới.
- 2 cảnh báo thử POST vào DB in-memory: danh sách hiện mức độ/giờ/"Đã lưu máy chủ"; Enter mở ảnh, Esc đóng, focus quay lại.
- Console: chỉ lỗi dev-only "eval() is not supported" (CSP chặn eval của React dev; production không dùng eval). Badge "1 Issue" trong ảnh là của Next dev.

Ảnh: `reports/visionai-control-desk/before-{1440,768,390,320}.jpeg`, `after-{1440,768,390,320}.jpeg`, `after-1440-running.jpeg`, `after-1440-evidence.jpeg`, `after-1440-details-open.jpeg`, `after-390-running.jpeg`, `after-login-1440.jpeg`. Ba chỉnh CSS nhỏ cuối (nút 44 px trong mục gập, nút "Xóa lịch sử" không xuống dòng, tiêu đề overlay xuống dòng trên mobile) làm sau khi chụp after-320/390.

## Thiết bị thật — NEEDS_REAL_DEVICE

- iPhone/Safari thật: canvas trên video, letterbox mới 4:3 trên mobile, wake lock, input 16 px. Chỉ thử Chromium giả mobile — **không** coi là PASS iPhone.
- Desktop 0.2.1 + camera RTSP văn phòng: mục RTSP gập/mở, start/stop/reconnect, lỗi 401. Không có Electron chạy trong phiên này.
- Checklist ngắn khi có thiết bị: (1) bật camera, thấy box đúng người; (2) xoay dọc/ngang, box vẫn khớp; (3) rút mạng/tắt camera 5 s → header "Mất tín hiệu"; (4) mở một cảnh báo, đóng bằng nút Đóng.

## P1 chưa làm trong phiên này (trung thực)

- Không khảo sát FFmpeg reconnect/cleanup Electron, idempotency cảnh báo giữa nhiều tab, retry Telegram, hàng đợi dao trên iPhone. Không thay đổi các phần đó.

## Rủi ro còn lại

- Trạng thái "Mất tín hiệu" bám theo frame clock: nếu watchdog tự phục hồi liên tục, chip có thể nhấp nháy giữa "Mất tín hiệu" và "Đang giám sát" (thấy khi test cố ý pause liên tục).
- Mobile dùng stage 4:3: camera dọc 9:16 vẫn letterbox (nhỏ hơn) — đúng toạ độ, nhưng chưa tối ưu diện tích.
- Mục "Chẩn đoán kỹ thuật" đóng mặc định: "Hiệu năng" (dao wasm · chạy N · cũ M) cần mở ra mới thấy.

## Rollback

`git revert ff0c4c5` (một commit code duy nhất; commit tài liệu riêng). Không có migration, không đổi API/schema/env.

## 3 việc tiếp theo

1. Chạy checklist thiết bị thật ở trên trên iPhone và Desktop 0.2.1 + RTSP văn phòng.
2. Push sau khi chủ dự án xem ảnh; kiểm tra CI `VisionAI CI` + `verify` trên SHA mới rồi mới deploy.
3. P1 còn lại: idempotency cảnh báo giữa tab và retry Telegram (có test hồi quy).

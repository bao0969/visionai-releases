# VisionAI — kết quả nhận diện và cảnh báo dao

**Cập nhật phát hành tạm theo yêu cầu người dùng 16/10/2026:** người dùng đã yêu cầu gộp bản mới nhất vào main trước, rồi tiếp tục giảm nhược điểm sau. Mô hình v4/ngưỡng0,35 được tích hợp theo quyết định này; kết luận nghiên cứu NOT_QUALIFIED do báo nhầm2,27% vẫn giữ nguyên. Worker WASM mặc định đã qua clip thử:18 quét, P95 551ms, không lỗi/quá hạn, cảnh báo5,43s. Hồ sơ hiện hành: [knife-v4/README.md](knife-v4/README.md). Các đoạn dưới là báo cáo trước quyết định phát hành tạm.

Cập nhật 10:59 16/10/2026 (giờ Việt Nam).

Mục tiêu: tìm đúng dao trên hơn 80% ảnh dương và phát cảnh báo người cầm dao.

| Phép kiểm | Tìm đúng ảnh có dao | Ảnh âm có box dao | Trạng thái |
|---|---:|---:|---|
| Validation v4, học trò YOLO11s 512 | 230/263 = 87,45% | 18/1.197 = 1,50% | Hoàn tất |
| TEST v4, cùng model/ngưỡng đã khóa | 419/461 = 90,89% | 22/970 = 2,27% | Hoàn tất |
| Lát video giữ lại trên TEST | 180/188 = 95,74% | — | Hoàn tất |

**Chưa đạt đồng thời ba tiêu chí nghiên cứu trên TEST v4.**

**Cảnh báo trình duyệt với đúng model mới đã chạy:** phát hiện người cầm dao lúc 4.93 giây của clip công khai. 16 lượt quét được chấp nhận, P50/P95 193/239 ms, không lỗi/khởi động lại. Một lượt đầu chậm 1.683 ms bị loại do quá hạn; không tính nó vào số liệu 16 lượt được chấp nhận. Giữ bằng chứng 1.300 ms, dùng xác nhận nhiều lần quét và giới hạn tuổi khung hình có sẵn.

Có bản ứng viên, manifest và biên bản trong `ung-vien-dao/`. Dùng `chay-demo-dao.ps1` để mở lại bài thử trên máy hiện tại; hướng dẫn và giới hạn ở `ung-vien-dao/README.md`.

Ngưỡng 0,35 chọn trên validation theo luật đã đăng ký trước; TEST chạy một lần, không đổi ngưỡng theo kết quả.

Dữ liệu v4: TRAIN 5.204 ảnh, validation 1.460, TEST 1.431. Tập giữ lại được chọn theo metadata trước huấn luyện từ corpus công khai phục hồi; khởi tạo COCO gốc, không dùng teacher cũ đã thấy nhóm giữ lại. Đây là đánh giá trên ảnh, chưa chứng minh độ chính xác camera công ty. Các khung cùng video có tương quan.

Cách tính: ảnh dương được tìm đúng khi ít nhất một dao nhãn thật khớp box ở IoU ≥0,5. Tỷ lệ ảnh âm có box khác với số sự kiện báo nhầm mỗi giờ camera. Điểm confidence trên box không phải tỷ lệ nhận diện.

Kiểm tra mã: 1.069 kiểm tra web, typecheck, lint phần sửa và build Next.js đạt. Thư viện SQLite cục bộ đã phục hồi đúng phiên bản/integrity trong lockfile. Model manifest và secret guard đạt. CI của main hiện tại đạt; các thay đổi cục bộ chưa được CI của commit mới chứng nhận.

Clip cảnh báo là bài thử phát triển riêng, không phải video TEST hoặc camera công ty. Chưa đo recall sự kiện hay số báo nhầm mỗi giờ camera, chưa gửi thông báo ngoài ứng dụng.

Bài TEST cũ 61,26% vẫn được lưu nguyên; không dùng validation 87,45% thay thế kết quả TEST.

Model học trò: SHA-256 `8dc1f5edb28e448fa79f19870a6a8d77c2f7e88e207c8572857b906beab9a33e`. Không thay model production hoặc gửi thông báo ra ngoài trong bài thử.

Bằng chứng: `ket-qua-validation-v4.json`, `kiem-tra-ma-nguon.json`, `trang-thai-github-actions.json` và `ket-qua-test-v4.json` khi lượt TEST hoàn tất.

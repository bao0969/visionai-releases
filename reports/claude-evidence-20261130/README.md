# VisionAI — bằng chứng công việc 28–30/11/2026

Nhánh `claude/bold-cannon-mnbgt2` lưu kết quả kiểm chứng dữ liệu và nghiên cứu té ngã để đối chiếu khi báo cáo. Người dùng chọn ứng viên té ngã v2 để đóng gói ngày 30/11. Mã ghi nhận trong nhánh này phục vụ nghiên cứu. Ứng viên vẫn ở thư mục báo cáo và chưa được triển khai.

## Kiểm chứng dữ liệu và báo cáo ngày 28/11

- [Commit kiểm chứng trên máy huấn luyện `ea8d60d`](https://github.com/bao0969/du-an/commit/ea8d60d8607b7ccb77a6a11560212d5fc6249e83), [báo cáo nguồn dữ liệu](../training-data-provenance-20261128.md), [slide PowerPoint](../training-data-provenance-20261128/VisionAI-bang-chung-du-lieu.pptx) và [biên bản đối chiếu tệp](../training-data-provenance-20261128/local-verification-20261128/).
- Biên bản kiểm gói ZIP ngày 28/11 ghi 191.554 mục, gồm 191.552 mục dữ liệu và hai tệp báo cáo/danh mục. Đối chiếu mẫu khớp SHA-256 400/400 ở nguồn và 400/400 ở ZIP. 7-Zip trả mã 0. [Biên bản ZIP và danh mục](archive-evidence.json).

## Nghiên cứu té ngã ngày 29–30/11

Mục tiêu do người dùng đặt là phát hiện ít nhất 90% ca ngã trong 3 giây, với tỷ lệ báo nhầm dưới 2% trên clip không ngã. Tập validation có 442 clip, gồm 44 ca ngã có mốc thời gian, 78 ca ngã chưa có mốc và 320 clip không ngã.

| Kết quả | Phát hiện trong 3 giây | Báo nhầm | Cách đo |
| --- | ---: | ---: | --- |
| v1 tốt nhất của OpenCode theo số ca bắt kịp | 26/44 | 6/320 | Runtime, validation |
| v2 HGB của Claude Code, ngưỡng 0,975 | **32/44 (72,7%)** | **4/320 (1,25%)** | Runtime TypeScript, validation |
| v3 chuỗi pose, ghép MLP và HGB | 34/44 | 6/320 | Mô phỏng Python, validation |
| Thử tầng xác minh hộp người 10 Hz | 32/44 | 4/320 | Tổ hợp tốt nhất bỏ qua tầng xác minh |

Claude Code thêm 18 đặc trưng té ngã và cho runtime v2 chấm tối đa 1,2 giây sau khi mất pose. Ứng viên có 248 đặc trưng. Độ trễ của các ca phát hiện đúng hạn có p50 **1,57 giây** và p95 **2,73 giây**. Tầng xác minh đã trích hộp cho đủ 2.696 clip và huấn luyện trên 27.671 mốc ở 10 Hz. Kết quả v2 đạt ngưỡng báo nhầm trên validation và còn thiếu mục tiêu phát hiện 90%. Tập test độc lập và camera của chủ dự án vẫn chưa được đánh giá cho ứng viên này.

- [Mã Python](../../training/pose_action_features_v2.py), [port TypeScript](../../lib/ai/action-features.ts), [bộ đọc mô hình](../../lib/ai/action-model.ts), [runtime](../../lib/ai/action-shadow.ts) và [công cụ đo replay](../../scripts/evaluate-action-runtime.mjs).
- [Kiểm tra Python–TypeScript](../../lib/ai/action-features.test.ts) trên [16 cửa sổ pose](../../tests/fixtures/action-features-v2-parity.json). Các cửa sổ được trích từ bộ HARE Day của Rawhatur Rabbi, Farhan Md. Siraj, Ummay Maimona Chaman, Abtahi Noor, Zonaed Ahmed và Aniqua Nusrat Zereen. [HARE Day](https://doi.org/10.5281/zenodo.24432867) · [mã và trích dẫn của tác giả](https://github.com/FarhanSafin/HARE-Fall-Detection) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Cấu hình khóa](LOCK.json), [mô hình đã khóa](model.json), [kết quả validation theo clip](runtime-validation.json), [mã thử nghiệm](experiment-scripts/) và [biên bản của các lần chạy](experiment-receipts/). Các script thử nghiệm là bản lưu sử dụng đường dẫn và dữ liệu trên máy của phiên gốc.

Codex chạy lại phép đo từ cùng mô hình, dữ liệu replay và runtime. Kết quả khớp từng byte với biên bản Claude Code trên checkout ban đầu. Trên bản lưu, kết quả của cả 442 clip trùng khớp và 31/31 bài kiểm tra action đã qua. Bản đưa lên GitHub đã bỏ trường đường dẫn media cục bộ và giữ SHA-256 của bản gốc trong `original_sha256`.

## Đóng gói dữ liệu ngày 30/11

Claude Code đã lập thêm **18.770 dòng kiểm kê**, xác minh **4.299/4.299** clip HARE Day theo SHA-256 của nhà phát hành, sửa phân loại video MOV và xuất báo cáo HTML cùng danh mục **763.040 dòng** trên máy. Kế hoạch ghi nối có **124 mục mới**. [Biên bản kiểm kê, mã SHA-256 và dung lượng tệp](archive-evidence.json).

Lần ghi nối vào `VisionAI_TongHop_DuLieu.zip` kết thúc với lỗi I/O `OSError: [Errno 22] Invalid argument`. Claude Code ghi nhận Windows mất kết nối ổ D: trong lúc ghi. Khi kiểm tra, vùng đầu tệp còn khớp bản sao lưu và thư mục trung tâm ở cuối tệp khác bản sao lưu. Lần khôi phục cũng gặp lỗi ghi. Claude Code đã dừng ghi lên D: và giữ hai bản sao lưu trên E:. Tình trạng gói hiện tại và khả năng mở ZIP chưa được xác nhận. Mã SHA-256 và kết quả 7-Zip ở mục ngày 28/11 thuộc phiên bản gói đã kiểm trước lần ghi nối.

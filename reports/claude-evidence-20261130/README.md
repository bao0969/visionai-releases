# VisionAI — bằng chứng công việc 28–30/11/2026

Nhánh `claude/bold-cannon-mnbgt2` lưu kết quả kiểm chứng dữ liệu và nghiên cứu té ngã để đối chiếu khi báo cáo. Người dùng chọn ứng viên té ngã v2 để đóng gói ngày 30/11. Mã ghi nhận trong nhánh này phục vụ nghiên cứu. Ứng viên vẫn ở thư mục báo cáo và chưa được triển khai.

## Kiểm chứng dữ liệu và báo cáo ngày 28/11

- [Commit kiểm chứng trên máy huấn luyện `ea8d60d`](https://github.com/bao0969/du-an/commit/ea8d60d8607b7ccb77a6a11560212d5fc6249e83), [báo cáo nguồn dữ liệu](../training-data-provenance-20261128.md), [slide PowerPoint](../training-data-provenance-20261128/VisionAI-bang-chung-du-lieu.pptx) và [biên bản đối chiếu tệp](../training-data-provenance-20261128/local-verification-20261128/).
- Biên bản kiểm gói ZIP ngày 28/11 (trước khi thêm dữ liệu té ngã) ghi 191.554 mục, gồm 191.552 mục dữ liệu và hai tệp báo cáo/danh mục. Đối chiếu mẫu khớp SHA-256 400/400 ở nguồn và 400/400 ở ZIP. 7-Zip trả mã 0. [Biên bản ZIP và danh mục](archive-evidence.json).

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

**Sự cố lần ghi đầu (08:28).** Windows mất kết nối ổ D: trong lúc ghi, và lần ghi nối dừng với lỗi `OSError: [Errno 22] Invalid argument`. Vùng đầu tệp vẫn khớp bản sao lưu, còn thư mục trung tâm ở cuối tệp thì khác. [Nhật ký lỗi](archive-final/append-fall-first-attempt-error.out).

**Khôi phục.** Sau khi người dùng cắm lại ổ D:, Claude Code ghi bản sao lưu thư mục trung tâm trở lại. Gói khôi phục có **75.371.325.054 byte**, SHA-256 `cdb2474616a95f222a2bcdbbaf016573053499bccb468fb075c93f3af0fc8d15`, trùng với gói đã kiểm ngày 28/11. [Nhật ký SHA](archive-final/central-directory-restore-sha.log).

**Ghi nối lại (09:47–09:57).** Lần này Claude Code ghi theo khối 4 MB, fsync mỗi 64 MB và giới hạn tốc độ 120 MB/s để ổ USB không bị ngắt.

- Đã ghi 124 mục mới (9.980.021.863 byte), danh mục mới và `BAO_CAO.html` tại offset 0.
- Vùng byte cũ không còn dùng được ghi số 0.
- Khi đọc lại, gói có 191.678 mục, không thiếu và không thừa mục nào. Cả 124/124 mục mới khớp SHA-256 với danh mục. [Nhật ký ghi nối](archive-final/append-fall.log) · [mã](archive-final/scripts/append_fall.py).

**Kiểm tra gói cuối (11:22).**

| Hạng mục | Kết quả |
| --- | --- |
| Tệp | `D:\VisionAI_TongHop_DuLieu.zip` |
| Dung lượng | **85.396.165.125 byte** (giải nén 88.390.758.946 byte) |
| SHA-256 | `737a57bde8a74aa86e3985dd2132a471a475d7779b9810cf98973989840edf0a` |
| Số mục | **191.678**: 191.676 mục dữ liệu, cộng `BAO_CAO.html` và `DANH_MUC_TUNG_TEP.csv` |
| 7-Zip `t` | Mã 0, `Everything is Ok`, 191.678 tệp |
| Đối chiếu danh mục | 763.040 dòng. Gói không thiếu và không thừa mục nào so với danh mục. 416.225/416.225 dòng trùng trỏ tới mục có cùng SHA trong gói. |
| Mẫu SHA-256 | 400/400 ở nguồn và 400/400 trong ZIP. CSV trong gói giống hệt bản trên máy. |

Biên bản: [7-Zip và SHA](archive-final/final-check.out) · [kết quả gói](archive-final/zip-result.json) · [kiểm tra độc lập](archive-final/review-final.json) · [báo cáo HTML trong gói](archive-final/BAO_CAO.html) · [mã đóng gói](archive-final/scripts/).

Danh mục CSV nặng 960.729.751 byte và chỉ có trong gói; SHA-256 của nó là `3fd776bab644dd7f3e3fc7bb90ce44eb2f9b2004d8a50a1b0b7b30fb39aeda0f`. Nhánh này không chứa ảnh, video, nhãn hay khóa bí mật nào.

## Đưa model ngã v2 lên main và desktop 0.2.21 (30/11)

Theo yêu cầu của người dùng, model v2 đã có trong ứng dụng để kiểm tra trên camera thật.

**Bản web (`main`).** Commit [`2023d17`](https://github.com/bao0969/du-an/commit/2023d17d5476f7cefaf9bff3a4f45123b6adea52) thêm vào bảng "Thử nhận diện hành động" ô **"Model ngã v2 (thử nghiệm, chỉ hiển thị)"**, mặc định tắt.

- Khi bật, ứng dụng tải `public/models/action-shadow/fall-v2.json`, SHA-256 `fafdf524…`.
- Khi đang dùng v2, cảnh báo té ngã và cuộc gọi bị khóa. Hành vi của v1 giữ nguyên.
- Bốn tệp runtime đưa lên có SHA-256 trùng với biên bản đo 32/44 ca ngã và 4/320 báo nhầm.
- Kiểm tra trước khi đẩy: 1.401/1.401 test, typecheck, lint, `next build`, kiểm tra manifest model và kiểm tra lộ khóa bí mật đều qua.

**Bản desktop 0.2.21.** Bản này build từ `2023d17` cộng phần việc chưa commit của opencode tại ngày 30/11, để giữ các tính năng đã có trong bản 0.2.20.

- Trước khi build: 1.415/1.415 test, typecheck, lint và compile Electron đều qua.
- Bộ cài `VisionAI-Desktop-Setup-0.2.21.exe` nặng 292.395.701 byte, SHA-256 `1f8d0c51ccac13d18cf946170067b6ae7e276289362c66319b78e0b731de2c5d`.
- Đã cài đè lên 0.2.20 tại `E:\CodexVisionAI\VisionAI-Desktop`, và Windows ghi nhận phiên bản 0.2.21.
- Sau khi cài, kiểm tra hệ thống `--doctor` và kiểm tra giao diện `--smoke-ui` đều trả `ok`.
- Bộ cài chưa được phát hành lên GitHub Release.

Biên bản: [kết quả phát hành](release-20261130/release-receipt.json) · [test main](release-20261130/main-tests.txt) · [test desktop](release-20261130/desktop-tests.txt) · [doctor](release-20261130/doctor.log) · [smoke UI](release-20261130/packed-smoke.log) · [latest.yml](release-20261130/latest.yml).

Còn mở: v2 chưa đạt mục tiêu phát hiện 90% ca ngã trong 3 giây. Kết quả của v2 trên camera thật cần người dùng kiểm tra. Claude Code không đăng nhập được Vercel hay GitHub Actions nên chưa xác nhận được trạng thái deploy và CI.

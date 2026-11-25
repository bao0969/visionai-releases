# So sánh trực tiếp các bản nhận diện té ngã VisionAI

Ngày 25/11/2026. So sánh các cấu hình đã khóa trên cùng 100 clip, gồm 30 cú ngã và 40 clip sinh hoạt của UR Fall camera 0, cùng 15 cú ngã và 15 clip sinh hoạt trong nhóm EVIORA-HAR giữ riêng của lần thử trước. Các nhóm này đã xuất hiện trong những báo cáo trước. Lần so sánh này giữ nguyên trọng số, ngưỡng, biểu quyết và nhãn, và không coi đây là một lần kiểm tra mù mới. [UR Fall](https://fenix.ur.edu.pl/~mkepski/ds/uf.html) · [EVIORA-HAR](https://doi.org/10.5281/zenodo.22239523).

Một cú ngã được tính là bắt đúng nếu có tín hiệu trong khoảng từ 0,3 giây trước đến 3 giây sau mốc ngã. Mọi clip sinh hoạt có ít nhất một tín hiệu được tính một báo nhầm. Clip ngã thiếu khung xương vẫn tính vào mẫu số. Mốc ngã UR Fall lấy từ nhãn nhà phát hành. Mốc EVIORA-HAR là ước lượng từ ảnh lấy mẫu mỗi nửa giây.

| Cấu hình | Bắt đúng lúc trên 45 cú ngã | Báo nhầm trên 55 clip sinh hoạt | UR Fall bắt đúng / báo nhầm | EVIORA-HAR bắt đúng / báo nhầm |
| --- | ---: | ---: | --- | --- |
| VisionAI khung xương tham chiếu ba9fcdb | 15/45 (33,3%) | 6/55 (10,9%) | 10/30 · 4/40 | 5/15 · 2/15 |
| Claude 904764b | 27/45 (60,0%) | 9/55 (16,4%) | 21/30 · 5/40 | 6/15 · 4/15 |
| Bản gộp 5 nhánh từng đạt xấp xỉ 89% | 41/45 (91,1%) | 33/55 (60,0%) | 30/30 · 29/40 | 11/15 · 4/15 |
| Bản gộp 9 nhánh | 43/45 (95,6%) | 34/55 (61,8%) | 30/30 · 30/40 | 13/15 · 4/15 |

Cả bốn cấu hình không có clip ngã báo trước cửa sổ đo. Trong chín nhánh chạy riêng, nhánh bắt nhiều cú ngã nhất đạt 36/45 với 15/55 clip sinh hoạt báo nhầm. Nhánh ít báo nhầm nhất vẫn có 9/55 clip sinh hoạt báo nhầm.

Bản gộp 9 nhánh đứng đầu về số cú ngã bắt đúng lúc. Cả bốn cấu hình vượt mức báo nhầm 2% của dự án, tương đương tối đa một báo nhầm trên 55 clip. VisionAI tiếp tục dùng cấu hình hiện tại trên Desktop, và kết quả bản gộp được giữ ở kiểm tra ngoại tuyến.

Bản tham chiếu và bản Claude chạy mã TypeScript đúng hai commit. Bản gộp chạy lại các nhánh đã khóa với dữ liệu đặc trưng đã trích, kiểm tra SHA-256 của cấu hình và trọng số, rồi đối chiếu ID và nhãn của toàn bộ 100 clip. Hai kết quả gộp trên EVIORA-HAR khớp từng clip với báo cáo đã lưu. Xem [báo cáo bản gộp](fall-fusion-20261123.md) và [báo cáo Claude](https://github.com/bao0969/du-an/blob/ce91f59a30665777929f02778745041420fb5445/reports/fall-sealed-20261125.md).

# Hành động (shadow): đếm đánh nhau/ngã, không cảnh báo

**Historical (2026-10-28).** The 2026-11-01 owner trial now targets falling and
running, on by default, with motion/temporal confirmation. Current instructions:
`docs/action-camera-trial.md`; evidence: `reports/fall-running-20261101.md`.

> Lịch sử bản shadow ngày 28/10. Từ 01/11/2026, theo yêu cầu chủ dự án,
> bản thử được bật sẵn và hiện ngay cạnh camera. Hướng dẫn hiện tại:
> [Thử nhận diện hành động](action-camera-trial.md).

Cập nhật 28/10/2026. Bộ phân loại khung xương trong
`reports/pose-action-shadow-20261028.md` chạy trên dashboard ở chế độ **shadow**:
nó chấm từng người, đếm số lần nó *sẽ* báo đánh nhau hoặc ngã, và hiện con số đó
trong "Chẩn đoán kỹ thuật". Nó **không** gửi cảnh báo, Telegram, không lưu gì,
không có `BehaviorKind`; phần "Nguy hiểm" của dashboard vẫn ghi "Không khả dụng".

## Bật

Đặt biến môi trường lúc build (Vercel → Settings → Environment Variables, hoặc
`.env.local` khi chạy máy):

```bash
NEXT_PUBLIC_VISIONAI_ACTION_SHADOW=on
```

Rồi build/deploy lại. Mặc định là tắt; giá trị lạ (`shadow`, `enabled`, để
trống…) cũng là tắt. Cần pose đang bật (`NEXT_PUBLIC_VISIONAI_POSE_POSTURE` không
phải `off`). Khi bật:

- trình duyệt tải thêm `/models/action-shadow/model.json` (1,5 MB, kiểm SHA-256
  trước khi dùng);
- worker pose được hỏi khoảng 3 lần/giây thay vì 1 lần/giây. Luật nghỉ khi một
  lượt quá 300 ms vẫn giữ nguyên, nên máy yếu sẽ tự chậm lại. Theo dõi dòng
  "Hiệu năng" sau khi bật.

## Đọc dòng "Hành động · đánh nhau/ngã"

Ví dụ: `thử, không cảnh báo · 6.50 giờ · 41230 cửa sổ · đánh nhau 3 lần (0.5/giờ) · ngã 1 lần (0.2/giờ) · nhịp pose 0.45 s · gần nhất: đánh nhau 14:05:12 #4+7 p0.97, …`

- **giờ**: thời gian camera thực sự chạy (bỏ các quãng dừng quá 10 giây).
- **cửa sổ**: số lần một người có đủ khung xương trong 3 giây gần nhất để chấm.
- **lần**: số sự kiện. Các lần chấm cùng loại cách nhau dưới 5 giây gộp thành
  một sự kiện, kể cả khi đến từ hai người của cùng một vụ, vì đó là số lần một
  cảnh báo sẽ đổ chuông.
- **nhịp pose**: khoảng cách trung vị giữa hai lượt pose. Model được train cho
  0,33-0,6 s. Nếu số này lớn hơn 0,6 s thì kết quả nằm ngoài vùng đã đo.
- **gần nhất**: giờ trên máy, track id và xác suất cao nhất của ba sự kiện mới
  nhất, để đối chiếu với camera.

Dừng camera thì số đếm cuối vẫn hiện (chữ "Đã dừng"). Tải lại trang hoặc bật lại
camera thì đếm lại từ 0.

## Cách đo báo nhầm

1. Bật shadow trên máy văn phòng với camera thật, chạy trọn giờ làm việc vài ngày.
2. Mỗi khi có sự kiện, ghi giờ trong "gần nhất" và xem lại camera lúc đó: thật
   hay nhầm, người ta đang làm gì (cúi nhặt đồ, vỗ vai, giơ tay…).
3. Cuối ngày chụp lại dòng tổng. Báo nhầm/giờ = số sự kiện nhầm / số giờ.
4. Nếu được, dàn dựng vài cảnh đẩy/vật ngã (an toàn, có đệm) trước camera để xem
   nó có bắt được không.

Chưa có ngưỡng nào được hứa trước. Đề xuất trước khi bàn tới cảnh báo thật: dưới
một báo nhầm mỗi ngày làm việc **và** bắt được phần lớn cảnh dàn dựng. Số đo trên
dữ liệu công khai cho thấy việc này chưa chắc đạt: trên bộ BIT-Interaction chưa
từng thấy, nó chỉ bắt 15/107 cảnh đánh nhau và gọi 9/32 cảnh cúi người là đánh
nhau.

## Tắt

Bỏ biến hoặc đặt `NEXT_PUBLIC_VISIONAI_ACTION_SHADOW=off`, build lại. Pose quay
về 1 lần/giây; không còn tải model.

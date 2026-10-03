# Pose: tư thế theo khớp xương (trước đây là shadow)

Cập nhật 03/10/2026. Từ bản này, pose **không còn chỉ là shadow**: verdict của
MediaPipe Pose Landmarker Full được dùng để quyết định ngồi/đứng khi nó nhìn thấy
khớp xương. Tên tệp giữ nguyên để các liên kết cũ không gãy.

## Luật quyết định (`lib/ai/posture-fusion.ts`)

Với mỗi người đang được theo dõi (trackId):

1. Có verdict pose **còn mới** (≤ 3,5 giây, và hộp người không đổi chiều cao quá
   20% so với lúc đo) và pose đã quyết định `sitting`/`standing` → dùng pose.
2. Pose thấy thân người nghiêng quá thẳng đứng (`torso-not-upright`: nằm, cúi gập)
   → `unknown` (không phải ngồi, dù hộp thấp và rộng).
3. Mọi trường hợp khác — không có pose, pose cũ, không thấy chân (bị bàn che),
   hai bên chân mâu thuẫn… → hộp quyết định như trước (`inferCoarsePosture`).

Kết quả được đưa vào phiếu bầu theo track của `lib/ai/posture-stabilizer.ts`, nên
hai nguồn được làm mượt giống nhau. Nhãn trên dashboard ghi "(theo khớp xương)"
khi tư thế đang hiển thị đến từ pose.

## Vì sao, và đo trên gì

Đo trên POLAR (ảnh stock ngang tầm mắt, CC BY 4.0) bằng đúng detector người,
crop pose và các hàm TypeScript của production; chọn luật trên val, chấm một lần
trên test (6.740 người):

| | chỉ hộp (trước) | pose rồi hộp (nay) |
|---|---|---|
| người ngồi được nhận là ngồi | 64,6% | **77,9%** |
| người đứng bị đọc thành ngồi | 20,9% | **9,0%** |
| hành động khác (cúi, ngồi xổm, nằm…) bị đọc thành ngồi | 63,4% | **47,3%** |
| độ chính xác trên phần đã quyết định | 78,6% | **91,0%** |

Chi tiết và cách tái lập: `reports/recognition-audit-20261003.md`.

**Chưa đo:** camera đặt cao nhìn xuống. Người ngồi quay mặt về camera có thể bị
co ngắn đùi trong ảnh và bị pose đọc thành đứng. Dòng chẩn đoán "heuristic
Ngồi→pose Đứng" đếm đúng loại bất đồng này; nếu nó tăng bất thường trên camera
thật, đặt `NEXT_PUBLIC_VISIONAI_POSE_POSTURE=off` rồi deploy lại để quay về chỉ
dùng hộp.

## Tài nguyên và an toàn

`app/pose-assets.ts` khai báo model, nguồn, giấy phép Apache-2.0 và SHA-256;
`pnpm run models:verify` kiểm tra cả ba tệp. Worker CPU riêng (`app/pose-worker.ts`)
xác minh hash trước khi chạy, nhận tối đa 6 crop vuông mỗi lần, không quá một
lần/giây. Lần chạy vượt 300 ms thì nghỉ gấp đôi độ trễ (tối đa 5 giây). Timeout
khởi tạo 15 giây, mỗi khung 1,5 giây; lỗi được đếm, worker tự khởi động lại tối
đa hai lần. Worker lỗi, chậm hoặc đang tải thì không có verdict mới, và tư thế
quay về hộp — đúng hành vi trước khi có pose. Mọi reset tracker (gián đoạn luồng,
ảnh kém chất lượng, đổi camera) xoá verdict theo track để không ghép nhầm người.

Đo trên máy văn phòng này với bản build production trong Chrome: ~200–390 ms
mỗi lượt pose. Đây là độ trễ của worker, không phải độ trễ cảnh báo.

## Vẫn cần

Footage được phép dùng từ đúng camera triển khai, có nhãn độc lập cho ngồi,
đứng, cúi, chuyển tư thế, người bị che/cắt, người xa và `unknown`; chia theo
video/buổi quay; đo confusion matrix, tỉ lệ cảnh báo sai mỗi giờ và độ trễ trên
thiết bị thật. Đến lúc đó, mọi con số trên là số đo trên ảnh stock, không phải độ
chính xác camera.

# Ghi lượt thử tại văn phòng / Office trial recording

## 1. Chuẩn bị / Prepare

Giữ nguyên vị trí, hướng board và AP trong mọi lượt; đồng bộ giờ máy ghi bằng giờ mạng vì nhãn dùng đồng hồ trình duyệt, còn CSI được ánh xạ sang giờ server. Mở bảng ghi lượt thử của board thật, bắt đầu lượt 10 phút; lượt thử yêu cầu gửi mỗi 4 giây. Không reset nền hoặc khai báo phòng trống khi văn phòng vẫn có người.

Keep the board and AP position and orientation fixed across trials. Synchronise the recording computer's clock: labels use browser time, while CSI maps to server time. Start a ten-minute trial in the real board's recording panel; it requests four-second posts. Keep the existing background; an occupied office is not an empty-room reference.

## 2. Đổi nhãn và hành động / Alternate labels and actions

Bấm nhãn đúng lúc bắt đầu mỗi đoạn: **background 1 phút → walking 1 phút → still 3 phút → background 1 phút → still 3 phút → walking 1 phút**. `background` nghĩa là nền văn phòng vẫn có người, người thử rời vùng board; `walking` là người thử đi lại; `still` là người thử ngồi/đứng yên tại vị trí đã chọn. `still` và `background` đều lặp lại ở hai đoạn không liền nhau để kiểm tra ảnh hưởng thời gian (ABAB); ghi lại thay đổi hoạt động của người khác. Bảng không có nút "không rõ": nếu một đoạn bị xáo trộn hoặc bấm nhầm nhãn, dừng lượt và ghi lượt mới. Bộ chuyển bỏ 10 giây sau mỗi nhãn và 130 giây đầu của mỗi đoạn `still` để loại thời gian giữ trạng thái có người.

Click each label when its segment begins: **background 1 min → walking 1 min → still 3 min → background 1 min → still 3 min → walking 1 min**. Background means the occupied office without the trial participant near the board; walking means that participant walks; still means they sit or stand motionless at the chosen position. Both still and background recur in non-adjacent segments for the ABAB time-confound check; note other people's activity changes. The panel has no "unknown" button: if a segment is disturbed or mislabelled, stop and record a new trial. Conversion excludes the first ten seconds after marks and the first 130 seconds of still, beyond the engine's occupancy hold.

## 3. Lưu và lặp lại / Export and repeat

Kết thúc và tải JSON gốc; giữ các lượt riêng biệt, không nối hoặc sao chép một lượt thành hai. Ghi **ít nhất hai lượt ở các thời điểm khác nhau**, một để điều chỉnh và một để kiểm thử; nếu thay đổi cách làm sau khi xem kết quả, cần lượt kiểm thử mới. Lệnh: `python -m training.wifi_har.site_trial trial-1.json trial-2.json --out runs/wifi-har/site-trial`. Một lượt chỉ có thống kê mô tả; nhiều lượt đánh giá bằng cách giữ nguyên từng lượt làm tập kiểm thử. Đầu ra: `A.npz`, `A25.npz`, `report.json`. A25 giữ tối đa 25 báo cáo thật mỗi post; post ngắn có mask, không bù thành dữ liệu thật; coverage tính trên 10 giây danh nghĩa.

Stop and download each original JSON. Keep trials separate; do not concatenate or duplicate one trial to create two. Record **at least two trials on different occasions**, one to tune and one to test; obtain a fresh test trial after changing the approach in response to results. Run `python -m training.wifi_har.site_trial trial-1.json trial-2.json --out runs/wifi-har/site-trial`. One trial produces descriptive summaries only; multiple trials hold out each whole trial for evaluation. Outputs are `A.npz`, `A25.npz`, and `report.json`. A25 retains up to 25 real reports per post; shorter posts have a mask, with no invented reports; coverage uses a nominal ten-second denominator.

## 4. Giới hạn kết luận / Interpret limits

So sánh `still` với `background` **không thể tách riêng một người khi những người khác đang di chuyển** trên cùng liên kết Wi-Fi. Background không bao giờ được gộp thành empty. Chỉ chọn `empty` khi thật sự đưa mọi người ra khỏi phòng; bảng chèn 15 giây `unknown` trước nhãn này và bộ chuyển vẫn bỏ thêm 10 giây chuyển tiếp. **Không tỷ lệ phần trăm nào trong thử nghiệm này đủ để xác nhận khả năng nhận biết phòng trống**; chưa có đoạn empty thật thì không có bằng chứng về phòng trống. Các cửa sổ chồng lấn có tương quan; ABAB không tự chứng minh nguyên nhân hay độ chính xác độc lập.

Comparing still with background **cannot isolate one person while others move** on the same Wi-Fi link. Never merge background into empty. Select empty only after everyone actually leaves the room; the panel inserts fifteen seconds of unknown before empty, and conversion also excludes the ten-second transition. **No percentage from this trial qualifies vacancy detection**; without genuinely empty-room segments there is no vacancy evidence. Overlapping windows are correlated, and ABAB alone proves neither causation nor independent accuracy.

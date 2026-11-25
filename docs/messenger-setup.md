# Gửi cảnh báo VisionAI qua Messenger (Page "Vision")

VisionAI gửi cảnh báo từ Facebook Page **Vision** tới Messenger của bạn, cùng nội
dung với Telegram: loại cảnh báo, **người đó là ai** (và nhận ra bằng khuôn mặt,
theo dõi liên tục hay chỉ "có thể là" theo trang phục), camera, ngày giờ, kèm ảnh.

## Một lần trên Meta for Developers

1. Vào <https://developers.facebook.com/apps>, **Create app**. Chọn mục dùng
   Messenger (ví dụ "Engage with customers on Messenger from Meta"), loại Business.
2. Trong app: **Messenger → Messenger API Settings**. Ở mục *Access tokens*, bấm
   **Add/Connect Page**, chọn Page **Vision**, rồi **Generate token**. Chép token này.
3. **App settings → Basic → App secret** → **Show**. Chép App Secret.
4. Tự đặt một chuỗi bí mật bất kỳ làm *verify token* (ví dụ 32 ký tự ngẫu nhiên).

Để app ở chế độ **Development** là đủ: bạn là admin của app nên Page vẫn nhắn
được cho bạn. Không cần App Review.

## Trên Vercel

Dự án `visionai-vn` → **Settings → Environment Variables** (Production), thêm:

| Biến | Giá trị |
|---|---|
| `MESSENGER_PAGE_ACCESS_TOKEN` | token của Page ở bước 2 |
| `MESSENGER_APP_SECRET` | App Secret ở bước 3 |
| `MESSENGER_VERIFY_TOKEN` | chuỗi bạn đặt ở bước 4 |

Rồi **Redeploy** bản production. Không dán các giá trị này vào chat, mã nguồn hay
trình duyệt; chúng chỉ nằm trên máy chủ.

## Khai báo webhook

Trong app Meta: **Messenger → Messenger API Settings → Configure webhooks**:

- Callback URL: `https://visionai-vn.vercel.app/api/messenger/webhook`
- Verify token: đúng chuỗi ở bước 4
- Bấm **Verify and save**, rồi ở Page Vision bấm **Add subscriptions** và chọn `messages`.

Webhook chỉ nhận tin có chữ ký đúng bằng App Secret; thiếu App Secret thì nó từ
chối mọi yêu cầu.

## Ghép nối trên dashboard

1. Đăng nhập VisionAI, kéo tới bảng **Cảnh báo qua Messenger (Page Vision)**.
2. Bấm **Tạo mã ghép nối**. Mã có dạng `VS-ABCD-EFGH`, hết hạn sau 10 phút.
3. Mở Messenger, nhắn đúng mã đó cho Page **Vision**. Page trả lời "Đã kết nối…" và
   bảng tự chuyển sang **Đã ghép nối**.
4. Bấm **Gửi tin thử** để kiểm tra.

Chỉ người nhìn thấy dashboard mới biết mã. Mã được lưu dạng băm và dùng một lần,
nhắn sai quá 20 lần thì mã bị huỷ. Muốn đổi người nhận, bấm **Ghép nối lại**.

## Giới hạn 24 giờ của Messenger

Messenger chỉ cho Page nhắn bạn trong **24 giờ** kể từ tin nhắn cuối của bạn tới
Page. Bảng trên dashboard ghi rõ hạn hiện tại. **Nhắn Page một tin bất kỳ mỗi ngày**
(ví dụ "ok") để luôn nhận được cảnh báo. Quá hạn, Messenger từ chối và VisionAI
ghi lý do `window-closed`. Telegram vẫn là kênh chắc chắn nhận được, nên giữ cả hai.

## Khi có lỗi

- "Messenger từ chối cảnh báo. Kiểm tra lại Page access token…": token sai hoặc
  đã bị thu hồi. Tạo token mới ở bước 2, cập nhật trên Vercel, redeploy.
- Không ghép nối được: kiểm tra webhook đã **Verify and save** và đã subscribe `messages`.
- Muốn đặt người nhận cố định thay cho ghép nối: `MESSENGER_RECIPIENT_ID` (PSID).

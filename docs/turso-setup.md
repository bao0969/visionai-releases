# Dựng kho dữ liệu Turso cho bản Vercel

Bản triển khai trên Vercel **không chạy được nếu thiếu bước này**. Đây không phải
một tính năng tuỳ chọn: ổ đĩa của serverless chỉ tồn tại trong một lần gọi hàm,
nên ứng dụng từ chối quay về SQLite cục bộ ở đó — ghi nhận rồi mất sạch còn tệ
hơn là từ chối ghi.

Thiếu cấu hình thì những thứ sau trả **503**:

| Endpoint | Hỏng cái gì |
| --- | --- |
| `/api/alerts` | Lịch sử cảnh báo không lưu và không đọc lại được |
| `/api/video-events/*` | Sự kiện không vào chỉ mục |
| `/api/video-search` | Không tìm được gì |
| `/api/auth/login` | **Không ai đăng nhập được** |

Cái cuối đáng chú ý: kho này cũng là nơi đếm số lần đăng nhập sai. Trên nhiều
instance, bộ đếm trong tiến trình không ép được giới hạn nào — mỗi instance một
bộ đếm — nên production từ chối đăng nhập thay vì âm thầm bỏ giới hạn.

## 1. Tạo database

Cần một tài khoản Turso. Không ai làm hộ bước này được.

1. Đăng ký ở <https://turso.tech> (gói free đủ dùng cho một triển khai nhỏ).
2. Tạo một database. Chọn region gần nơi bản Vercel chạy nhất — mỗi truy vấn là
   một vòng HTTP, nên khoảng cách địa lý thành độ trễ thật.
3. Lấy hai giá trị:
   - **Database URL**, dạng `libsql://ten-db-tentaikhoan.turso.io`
   - **Auth token**, tạo ở mục *Tokens* của database đó

Bằng CLI thì tương đương:

```bash
turso db create visionai
turso db show visionai --url
turso db tokens create visionai
```

## 2. Kiểm tra trước khi trỏ production vào

Chạy ở máy bạn, với hai giá trị vừa lấy. Lệnh này không in token ra đâu cả:

```bash
TURSO_DATABASE_URL=libsql://ten-db.turso.io TURSO_AUTH_TOKEN=... pnpm run doctor:turso
```

Nó làm hai việc:

- chạy **đúng những migration production chạy** — import thẳng từ các store, nên
  không thể lệch so với thực tế;
- thử từng dạng câu lệnh mà ứng dụng phụ thuộc: `PRAGMA table_info`, partial
  unique index, `ON CONFLICT ... WHERE ... DO NOTHING`, `RETURNING`,
  `LIMIT -1 OFFSET`, `json_extract`, `COLLATE NOCASE`, và batch.

Mỗi phép kiểm hỏng đều nói rõ **tính năng nào mất**, không chỉ nói là hỏng. Thoát
với mã 1 nếu có gì không chạy, nên gắn được vào quy trình phát hành.

Lý do phải kiểm: nếu một cú pháp không được hỗ trợ thì **không có gì báo động cả**
— request đầu tiên sau khi deploy ném lỗi bên trong một lazy initialiser, endpoint
trả 503, và tính năng biến mất cho tới khi có người đọc log.

Sau khi chạy xong, các bảng đã được tạo sẵn. Production dùng chính những bảng đó,
không cần thao tác gì thêm.

## 3. Đặt biến trên Vercel

**Settings → Environment Variables**, thêm cho cả ba môi trường (Production,
Preview, Development):

| Tên | Giá trị |
| --- | --- |
| `TURSO_DATABASE_URL` | `libsql://ten-db.turso.io` |
| `TURSO_AUTH_TOKEN` | token vừa tạo |

Rồi **Redeploy**. Biến môi trường chỉ có tác dụng với lần dựng sau khi đặt.

## 4. Xác nhận

Đăng nhập vào bản deploy rồi mở DevTools → Console. Trước đây `/api/alerts` trả
500; giờ phải là **200**. Bảng lịch sử cảnh báo hiện "Chưa có cảnh báo nào" thay
vì một câu báo lỗi.

## Chạy cục bộ thì sao

Để trống cả hai biến. Khi đó ứng dụng dùng file SQLite trong `./data/`, và bộ đếm
đăng nhập sai chạy trong tiến trình — chấp nhận được vì chỉ có một tiến trình.
Chỉ bản production (`VERCEL=1` hoặc `NODE_ENV=production`) mới bị cấm hạ cấp.

## Dung lượng

Sự kiện video và ảnh bằng chứng có trần mặc định: 5000 sự kiện, 200 ảnh, mỗi ảnh
tối đa 512KB, 200 dòng lịch sử tìm kiếm. Ảnh của sự kiện cũ bị bỏ **trước** khi
bản thân sự kiện bị xoá — ghi nhận chuyện đã xảy ra đáng giữ hơn tấm ảnh kèm theo.
Sửa bằng `VIDEO_EVENT_LIMIT`, `VIDEO_EVENT_SNAPSHOT_LIMIT`,
`VIDEO_EVENT_SNAPSHOT_MAX_BYTES`, `SEARCH_HISTORY_LIMIT`.

Clip video **không** vào database. Chúng ở lại trình duyệt đã ghi được, và chỉ mục
lưu độ dài clip chứ không lưu nội dung — một cơ sở dữ liệu không phải kho video.

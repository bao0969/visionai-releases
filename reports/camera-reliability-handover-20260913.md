# Bàn giao — độ ổn định nhận diện camera, 13/09/2026

Điểm xuất phát: `f28212a93ed5f2dcb2d77ad063700559cecdbb7e` (main).
Nhánh làm việc: `fix/camera-reliability`.

Tài liệu này nói **đã sửa gì, bằng bằng chứng nào, và còn thiếu gì**. Không có
tuyên bố nào về độ chính xác trên camera thật, vì chưa đo — xem
[docs/measurement-status.md](../docs/measurement-status.md).

## Kiểm thử: before / after

| Hạng mục | Trước | Sau |
| --- | --- | --- |
| `pnpm run test:web` | 156 pass | 302 pass |
| `python -m pytest tests` | 53 pass | 74 pass |
| `npx tsc --noEmit` | sạch | sạch |
| `pnpm run lint` | 0 lỗi / 3 cảnh báo | 0 lỗi / 3 cảnh báo (cùng 3 cảnh báo `<img>` cũ) |
| `pnpm run build:vercel` | pass | pass |
| `cd electron && pnpm run compile` | TS2322 tại `rtsp.ts:92` | pass |
| `cd electron && pnpm run typecheck:tests` | không có | pass |
| `cd electron && pnpm run selftest` | TS2322 ở bước compile | bước compile pass; bước Electron chưa chạy được ở đây |

Đây là **kiểm thử software**, không phải đo độ chính xác camera. 146 test web và 21
test Python mới đều bám vào một lỗi cụ thể; mỗi lỗi đều được xác nhận là fail trước
khi sửa.

Chưa chạy: `cd electron && pnpm run selftest`. Bước `compile` của nó đã pass; bước
`electron selftest.cjs` không chạy được trong môi trường làm việc này — chính
`electron --version` cũng exit 1 không in gì, và binary nằm ở đường dẫn 317 ký tự,
vượt `MAX_PATH` 260 của Win32. Cả hai đều là giới hạn môi trường, không liên quan
đến code. **Phải chạy lệnh này trên máy có Electron hoạt động trước khi phát hành
bản desktop**, vì kho camera dùng `safeStorage` của Electron.

Lifecycle của FFmpeg được tách sang `electron/stream-sessions.ts` (không import
`electron`/`ffmpeg-static`) và được phủ bởi 10 test chạy trong `test:web`;
`describeFailure` vẫn được `selftest.cjs` kiểm qua `rtsp.ts` re-export.

### Một lỗi đã lọt qua, và vì sao

`StreamProcess` khai báo `kill(signal?: string)`. `ChildProcess.kill` nhận
`number | NodeJS.Signals`, và `string` không assignable theo **cả hai** chiều — nên
`electron/rtsp.ts:92` không compile được (TS2322), trong khi mọi test ở đây vẫn pass
vì fake tự viết cũng dùng `string`.

Hai lỗ hổng cùng lúc: `tsc` ở root loại trừ `electron/`, và
`electron/tsconfig.test.json` chỉ gồm `*.test.ts` + `stream-sessions.ts` — không có
gì chạy được mà không cài Electron lại type-check `rtsp.ts`.

Đã chặn lại: `electron/stream-sessions.test.ts` giờ chứa đúng phép gán đã vỡ —
`const spawnRealChild = (): StreamProcess => spawn(...)` với tiến trình con **thật**
của `node:child_process` — cộng một test runtime đẩy nó qua
`startStreamSession`. `FakeChild.asProcess()` cũng bỏ `as unknown as` nên fake bị
kiểm tra cấu trúc thay vì được miễn. Thu hẹp lại tham số sẽ làm
`cd electron && pnpm run typecheck:tests` fail với đúng thông báo TS2322 đó — đã
kiểm bằng cách tạm khôi phục lỗi.

Lưu ý: `node --experimental-strip-types` **xoá** kiểu mà không kiểm, nên chốt chặn là
`typecheck:tests`, không phải `node --test`. Phần runtime của test mới kiểm một việc
khác: tiến trình con thật chảy dữ liệu qua được và bị `stopStreamSession` kill thật.

## Lỗi đã sửa

Mỗi dòng: lỗi → hậu quả thực tế → test chặn nó quay lại.

### 1. RTSP lifecycle

| Lỗi | Hậu quả | Test |
| --- | --- | --- |
| `fail()` dùng chung cờ `settled` với `succeed()` | Mọi lỗi sau khi phát được đều bị bỏ: camera rút dây, SourceBuffer lỗi, FFmpeg thoát — người vận hành xem khung hình đứng yên dưới nhãn "ĐANG GIÁM SÁT" | `app/rtsp-stream.test.ts`: 4 test (mất mạng, lỗi MSE, append throw, reject một lần) |
| `close`/`error` của child cũ xóa mapping của child mới | `stopStream` thành no-op, FFmpeg mới bị bỏ rơi, mã thoát của child cũ báo thành lỗi của luồng mới | `electron/stream-sessions.test.ts`: 3 test (restart, đổi camera, stop rồi thoát) |
| Hàng chờ append không giới hạn | Backlog tăng không chặn khi main thread bận | `app/rtsp-stream.test.ts`: giới hạn byte và giới hạn tuổi |
| FFmpeg thoát mã 0 bị im lặng | Luồng live kết thúc "bình thường" nghĩa là camera ngừng gửi — không ai được báo | `electron/stream-sessions.test.ts`: exit 0 vẫn là sự cố |

Thêm: mỗi phiên FFmpeg có `sessionId`; dữ liệu/lỗi của phiên đã bị thay thế bị bỏ.
Kết nối lại có backoff hữu hạn (4 lần, ~15s) và không thể hồi sinh sau `stop()`.
Quá giới hạn hàng chờ thì **kết nối lại từ init segment**, không bỏ fragment giữa
luồng (bỏ một fragment fMP4 để lại lỗ decoder không parse qua được).

### 2. Frame freshness

`video.readyState` vẫn ≥ 2 khi luồng đứng hình, và vòng lặp đếm chu kỳ inference
thay vì khung hình. Một khung hình đóng băng được chấm lại liên tục đến khi mọi luật
thời gian đều xác nhận.

`app/frame-clock.ts` quyết định "khung hình mới" từ tiến độ media
(`requestVideoFrameCallback` `mediaTime`/`presentedFrames`, hoặc `video.currentTime`),
không bao giờ từ đồng hồ thực và không bao giờ từ "không có gì chuyển động" — cảnh
tĩnh trước camera đang chạy vẫn sinh khung hình mới và vẫn phải được chấm.

10 test trong `app/frame-clock.test.ts`, trong đó: đứng hình với readyState ≥ 2
không cộng bằng chứng; cảnh tĩnh vẫn được xử lý; thời gian thực trôi qua không biến
khung hình cũ thành mới; seek và mediaTime nhảy lùi là gián đoạn.

### 3. Tracking

`box@100ms → []@200ms → cùng box@300ms` đổi ID 1→2 dù TTL = 2000ms: mọi track không
khớp đều bị xóa, nên TTL không bao giờ với tới được. Mỗi lần detector miss một khung
là người đó được đánh số lại và mọi timer theo track reset.

`lib/ai/person-tracker.ts`: tách `tracks` (quan sát được khung này) khỏi `lost`
(trong TTL, không thấy), ghép một-một theo IoU tốt nhất toàn cục nên không phụ thuộc
thứ tự detection hay thứ tự score, và xử lý mốc thời gian lùi (jitter nhỏ thì kẹp,
nhảy lớn thì coi như đồng hồ mới và không mang danh tính qua).

`lib/ai/posture-stabilizer.ts`: giữ phiếu tư thế cho track còn trong TTL, không chỉ
track đang thấy.

### 4. Timer và sự kiện theo người

`positive@100ms, negative@200/1000ms, positive@1700ms` vẫn `confirmed=true`: khung
âm tính chỉ làm mới `lastObservedAt`, còn mốc bắt đầu thì sống sót.

`lib/ai/track-hold-tracker.ts` có ba trạng thái: `positive` / `negative` /
`unknown`. Âm tính đã quan sát được làm đứt chuỗi ngay. `unknown` nối chuỗi trong
grace window nhưng **khoảng thời gian không quan sát được không bao giờ được tính là
thời gian đang giữ** — nên thời gian thực và thời gian xác nhận là hai số khác nhau,
có chủ đích.

`lib/ai/decision-engine.ts` tách khỏi React: mọi hành vi được đánh giá mỗi khung từ
cùng một observation, ưu tiên knife/intrusion **chỉ** chọn tiêu đề. Trước đây timer
điện thoại chỉ được cập nhật trong nhánh `phoneUse.sitting` của chuỗi else-if nằm
dưới nhánh dao và nhánh xâm nhập — nên một ứng viên dao làm timer đóng băng rồi tiếp
tục sau như chưa có thời gian nào trôi qua.

Dedup theo `camera | behavior | track | evidence`: hai người cùng ngồi cầm điện
thoại tạo hai sự kiện. Trước đây dùng một chuỗi `activeIncident` toàn cảnh, nên sự
kiện của người thứ hai bị chặn và hành vi nào ghi chuỗi sau cùng sẽ xóa cooldown của
hành vi kia.

17 test trong `lib/ai/decision-engine.test.ts`.

### 5. Bằng chứng và gửi cảnh báo

`captureEvidenceImage()` đọc `overlayDetectionsRef.current`, nhưng ref đó chỉ được
ghi **sau** mọi `saveAlert()` trong chu kỳ — nên thumbnail luôn mang khung bao của
khung hình trước, và đúng khung hình người review cần kiểm tra là khung duy nhất
không bao giờ được vẽ.

Giờ khung hình và khung bao của nó được đóng băng **trước** khi có sự kiện nào, rồi
truyền theo giá trị. Mỗi sự kiện mang `frameId`, `mediaTime`, `captureTime`,
`trackId`, loại hành vi, model SHA-256, config version, `confidence` kèm
`confidenceBasis` nói rõ nó đo cái gì, và `reason` người review đối chiếu được.
Không còn `confidence: 0` hardcode; điểm phát hiện người không còn bị gọi là độ tin
cậy tư thế (đó là hai số khác nhau và giờ hiển thị thành hai số).

`lib/alert-delivery.ts`: kiểm `response.ok`, chỉ thử lại khi thử lại có thể thành
công (lỗi mạng, 429, 5xx — không thử lại 400/401/413), khóa idempotency suy ra từ
sự kiện nên thử lại là ghi đè cùng một hàng, và trạng thái chưa đồng bộ hiển thị
được. Lỗi lưu trữ không làm ngừng nhận diện. 401 thì đăng nhập lại ngay thay vì chờ
heartbeat 60 giây.

Ảnh gốc đầy đủ cho review: tùy chọn, mặc định tắt, giữ tối đa 20 ảnh gần nhất.
Thumbnail chỉ phục vụ UI.

13 test trong `lib/alert-delivery.test.ts`.

### 6. Feedback → training

`prediction=knife, verdict=wrong, reason=false_positive`, không có `correctedLabel`
vẫn xuất `trainingLabel=knife` — đúng ngược lại với điều người review vừa nói, và là
đường ngắn nhất để dạy lại chính lỗi đó.

`lib/ai-review/export.ts`: dự đoán bị từ chối không bao giờ là nhãn của chính nó.
False positive xuất thành mẫu âm (`polarity: 'negative'`, `negativeFor`), review
"wrong" không xác định được ground truth thì vào `reviewQueue`, và mỗi hàng mang
`groundTruthSource` nói nhãn đó đến từ đâu.

`app/alert-feedback.ts`: phản hồi về **sự kiện** không còn được xuất như ground truth
đã kiểm tra về **vật thể** (`scope: 'event_feedback'`, `verified: false`,
`groundTruth: null`).

### 7. Evaluator

CLI có thể trả `BENCHMARKED` / exit 0 khi media thiếu hoàn toàn, và
`--allow-training-overlap` nâng một lần chạy bị nhiễm lên trạng thái sạch.

Trạng thái giờ là xấu nhất trong `UNVERIFIED` / `LEAKED` / `DATA_GAP` /
`BENCHMARKED`, kèm lý do chặn; chỉ `BENCHMARKED` đặt `promotable: true`.
`--allow-training-overlap` chỉ mua được metric chẩn đoán.

Thêm: bắt buộc `--model` và hash nó vào báo cáo; corpus manifest hash tái lập được;
thư mục corpus không có trên máy là `UNVERIFIED` chứ không phải sạch; phát hiện
near-duplicate bằng perceptual hash (re-encode/resize/đổi định dạng không lọt được);
`--training-manifest` bắt trùng ở mức video/session; `prediction_status` phân biệt
"chạy và không thấy gì" với "chưa chạy / bị bỏ / lỗi"; `coverage` báo mẫu số.

14 test CLI end-to-end trong `tests/test_golden_cctv_cli.py`.

### 8. Parity live ↔ replay

`lib/replay/replay.ts` chạy lại clip có mốc thời gian qua **đúng** các module mà
vòng lặp live chạy. Không có bản cài đặt thứ hai nào của tracking, association hay
xác nhận thời gian.

Adapter Python (`training/offline_coco_adapter.py`) được sửa đúng 4 điểm lệch mà
audit nêu, và giờ được kiểm bằng fixture sinh từ `app/vision.ts`:

- NMS theo class, có cắt 240 ứng viên và cap 40 — trước đây NMS không phân biệt
  class nên điện thoại áp vào thân người bị khung người loại bỏ;
- heuristic tư thế có quy tắc bề rộng tương đối và trạng thái `unknown`;
- decode tách khỏi session run, nên model COCO dùng chung chạy một lần và decode một
  lần cho mỗi nhánh (gộp allowlist **không** tương đương — test chỉ ra ứng viên nào
  bị mất);
- `phone_use` xuất với `prediction_status: "skipped"` kèm lý do, vì association và
  xác nhận thời gian không được tái tạo ở đây. Trước đây xuất `[]` với trạng thái
  "đã chạy", và evaluator chấm mỗi khung là một âm tính đúng.

Phạm vi của adapter được ghi thẳng trong docstring: **metric detector, không phải
metric hành vi production**.

Báo cáo từ `scripts/replay-benchmark.ts` gồm precision/recall/F1 theo hành vi,
confusion matrix tư thế (chấm nhãn **đã ổn định**, vì đó là nhãn sinh ra cảnh báo),
false alarms trên mỗi giờ camera, missed-event rate, độ trễ phát hiện p50/p95, ID
switches, posture flips, và coverage theo distance/occlusion/lighting. Số không có
ground truth đứng sau là `null`, không phải 0.

### 9. Hiệu năng và model registry

COCO chạy `session.run` hai lần trên cùng một khung hình (một cho điện thoại, một
cho tư thế) — cùng session, cùng pixel. Giờ chạy một lần, decode hai lần với
threshold/allowlist cũ, giữ nguyên semantics.

Manifest khai báo 5 model, trên đĩa có 2. Loader vẫn thử tải `phoneFallback` mỗi lần
khởi động — một 404 chắc chắn, báo thành "chưa tải được", đọc như sự cố mạng chứ
không như một asset chưa bao giờ được xuất bản. `lib/ai/model-registry.ts` phân biệt
ba trạng thái: đã tải / không có trong bản build / đã thử và thất bại.

Thêm: weights được tải một lần, hash, và từ chối nếu lệch — nên `modelVersion` trong
sự kiện là một sự thật chứ không phải hằng số build-time. Mỗi session được probe một
lần và đối chiếu hợp đồng input shape / output rank / số kênh class trước khi có
khung hình nào đi qua (decoder suy số lớp từ manifest, nên output lệch không bị từ
chối mà bị diễn giải lại thành khung bao hợp lý ở chỗ sai). Quyết định WebGPU dựa
trên việc **xin được adapter**, không phải `navigator.gpu` tồn tại. Session được giải
phóng khi dừng giám sát.

Hiển thị thời gian từng stage (capture/quality/inference/decode/decide/draw) và đếm
khung hình (mới / đã chấm / lặp / đứng hình / không dùng được).

### 10. Chất lượng nhận diện

- Tư thế có trạng thái `unknown` cho khung người quá hẹp so với khung hình. Trước
  đây bị ép thành "ngồi", khiến mọi người ở xa hoặc bị bàn che đủ điều kiện cho cảnh
  báo "ngồi cầm điện thoại" trên không có bằng chứng nào. Đánh giá ảnh hưởng: giảm
  báo sai; mất recall không đáng kể vì người rộng 6% khung hình chỉ vài chục pixel,
  điện thoại trong tay họ không phân giải được.
- Association chia ba mức `visible_only` / `near_person` / `held_candidate`, và một
  vật chỉ thuộc về **một** người (trước đây `personsHoldingKnife` sinh một ứng viên
  cho mỗi người mà khung dao chạm tới, nên hai người đứng gần biến một con dao thành
  hai ca "đang cầm dao"). Dao trên bàn trước mặt người là `near_person`, không phải
  `held_candidate`.
- `app/roi.ts`: hình học crop từ khung **gốc** cho nhánh điện thoại/dao, kèm map
  ngược về toạ độ khung làm việc và chỉ số độ phóng đại để bỏ qua crop vô ích. Mặc
  định tắt: lợi ích độ chính xác **chưa đo**.
- `lib/ai/pose-shadow.ts`: khung shadow mode cho model keypoint ứng viên — phải khai
  báo license, version, hash, hợp đồng input/output và ngân sách tính toán mỗi khung
  trước khi được chạy; timeout mất một khung hình chứ không mất session; vượt ngân
  sách vẫn so sánh được nhưng bị đánh dấu không đủ điều kiện deploy. Chưa có artefact
  ứng viên trong repo.
- `lib/ai/camera-profile.ts`: ngưỡng riêng theo camera và lens correction chỉ có hiệu
  lực khi có bằng chứng calibration (khi nào, phương pháp gì, ở độ phân giải nào, bao
  nhiêu mẫu).

### 11. Lỗi phụ

- `lib/voice/voice-store.ts` chuyển sang adapter dùng chung. Trước đây mở
  `better-sqlite3` riêng — chạy được trên desktop và **im lặng không chạy được** trên
  Vercel (filesystem ephemeral ngoài /tmp), nên cài đặt và lịch sử voice hoặc ghi
  lỗi hoặc biến mất giữa các invocation, trong khi alert history và video search đã
  ở trên adapter và lưu được vào Turso. Dữ liệu cục bộ không cần copy: adapter mở
  đúng tệp các bảng này vốn đã nằm trong. `migrateVoiceStore` tường minh, idempotent,
  nâng cấp được bảng cũ thiếu cột, và có test cho cả bảo toàn dữ liệu và chạy lại
  nhiều lần.
- Phiên hết hạn giữa lúc giám sát: 401 khi gửi cảnh báo được báo ngay và đăng nhập
  lại, thay vì chờ heartbeat.
- README có bảng model/hành vi thực sự khả dụng; 16 báo cáo cũ được đánh dấu là tài
  liệu lịch sử; benchmark knife synthetic có tệp ghi rõ **đã thu hồi** và vì sao.

## Còn thiếu — dữ liệu, không phải code

Công cụ đã có và chạy được. Thiếu footage từ camera sẽ chạy thật, kèm ground truth
độc lập, chia theo buổi quay trước khi tuning. Danh sách chính xác và số lượng tối
thiểu đề xuất: [docs/measurement-status.md](../docs/measurement-status.md).

Thiếu nhất là **cảnh bình thường dài** (4–6 giờ, không có hành vi cần cảnh báo). Đó
là mẫu số của false-alarm mỗi giờ camera, và không có nó thì "precision 0.9" không
nói được người vận hành bị ngắt quãng bao nhiêu lần mỗi giờ.

## Giới hạn còn tồn tại

1. **Không có số đo độ chính xác trên camera thật.** Mọi con số trong repo là metric
   detector trên ảnh stock, hoặc đã bị thu hồi.
2. **Tư thế vẫn là heuristic tỉ lệ khung bao** cộng bỏ phiếu theo track, không phải
   bộ phân loại pose. Khung shadow mode đã có, model ứng viên thì chưa.
3. **"Đang cầm" vẫn là hình học khung bao.** `held_candidate` được đặt tên như vậy có
   chủ đích: không có model pose nên không có quan sát nào về bàn tay.
4. **Model dao chưa kiểm chứng trên camera thật** — chỉ ảnh stock.
5. **Lợi ích của ROI crop chưa đo**, nên mặc định tắt.
6. **Chưa calibrate camera nào**, nên mọi profile đang dùng ngưỡng mặc định.
7. **Chưa chạy Electron selftest.** `compile` đã pass; `electron selftest.cjs` không
   chạy được ở môi trường này (Electron không khởi động được, đường dẫn binary 317 ký
   tự vượt `MAX_PATH`). Phải chạy trên máy có Electron hoạt động trước khi phát hành
   bản desktop.
8. **Đấm / tát / bạo lực / cầm vũ khí vẫn tắt** — binary 9 lớp chưa bao giờ tồn tại.
   Không bật lại bằng cờ hay rule hình học.

## Lệnh tái hiện

```bash
pnpm install
pnpm run test:web
python -m pytest tests -q
npx tsc --noEmit
pnpm run lint
pnpm run build:vercel
cd electron && pnpm install && pnpm run compile && pnpm run typecheck:tests
# Phải chạy trên máy có Electron hoạt động:
cd electron && pnpm run selftest

# Sinh lại fixture parity từ production decoder (app/vision.ts).
pnpm run fixture:decode
```

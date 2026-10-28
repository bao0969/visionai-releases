# VisionAI behavior sequence dataset

Trạng thái: **chỉ có clip từ dataset công khai (MEVA, CAUCAFall, SPHAR lọc giấy phép, GMDCSA-24)**; một bộ phân loại khung xương đã được train thử, chưa đưa vào sản phẩm (`reports/pose-action-candidate-20261028.md`). Chưa có clip nào từ camera triển khai.

Mỗi sample phải là một sequence hoặc clip gắn với `cameraId`, `sessionId`, `trackId`, start/end timestamp, condition metadata và reviewer. Split theo session/clip, không split từng frame.

Class folders gồm behavior mục tiêu và bắt buộc `normal`, `hard-negatives`. Hard negatives cần bao gồm: giơ tay != đánh; bắt tay/ôm/đùa != bạo lực; gãi mặt != dùng điện thoại; đưa đồ != cầm vũ khí.

Không tự động đưa clip camera vào train. Quy trình: raw/review queue -> human feedback/label -> dedupe -> leakage-safe split -> train/val/test.

## Clip từ dataset công khai

Media (`*.mp4`, `*.avi`) và `manifests/` không commit; tạo lại từ `datasets/external/` bằng:

```bash
python training/ingest_meva.py --meva datasets/external/meva --out behavior-dataset
python training/ingest_caucafall.py --cauca datasets/external/caucafall --out behavior-dataset
python -m training.ingest_sphar --sphar datasets/external/sphar --out behavior-dataset
python -m training.ingest_gmdcsa24 --gmdcsa datasets/external/gmdcsa24 --out behavior-dataset
```

`manifests/<source>.jsonl` có một dòng mỗi clip với `visionai_label`, `source_label`, `split`, `split_group`, `session_id`, `camera_id`, `track_id`, khoảng frame nguồn, license và `checksum`. `manifests/<source>.summary.json` ghi số clip theo split/label và kết quả kiểm tra leakage.

- **MEVA** (CC BY 4.0): mỗi instance `src_status: good` thành một clip H.264, gồm khoảng hoạt động cộng 1 giây hai đầu (tối đa 10 giây), crop theo hợp các box của người thực hiện. Split theo cửa sổ ngày/giờ: các clip cùng ngày bắt đầu cùng giờ hoặc chồng thời gian là một nhóm, vì nhiều camera quay cùng một khoảnh khắc. MEVA không công bố danh tính diễn viên, nên cùng người có thể xuất hiện ở split khác vào ngày khác.
- **CAUCAFall** (CC BY 4.0): 100 clip gốc chép nguyên byte, split theo người (6/2/2 trên 10 người). `first_fall_frame` lấy từ nhãn từng frame của tác giả. Quỳ và nhảy là `hard-negatives`, không phải ngã.

- **SPHAR** (lọc theo tiền tố tên file): chỉ `utint_`, `virat_`, `meva_` được train; `bitint_` (phi thương mại) và `casia_` (nghiên cứu) có `split: benchmark`, chỉ dùng để đo. Clip được hard-link, không sửa.
- **GMDCSA-24** (MIT): clip ngã vào `falling`, clip sinh hoạt vào `normal`, giữ các đoạn có mốc thời gian; split theo người.

`falling` chỉ dùng cho mô hình ngã riêng (`fall_r3d18_*`); không phải `BehaviorKind` của alert.

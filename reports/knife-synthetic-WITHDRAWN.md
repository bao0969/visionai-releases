# Benchmark knife synthetic — ĐÃ THU HỒI

> **ĐÃ THU HỒI — 13/09/2026.** Số liệu trong tài liệu này không hợp lệ: 35/39 ảnh `final_test` trùng dữ liệu huấn luyện, nên chúng đo khả năng ghi nhớ chứ không phải khả năng tổng quát hóa. Không trích dẫn. Trạng thái đo lường hiện tại: [docs/measurement-status.md](../docs/measurement-status.md).

Các tệp bị ảnh hưởng:

- `knife-synthetic-dev-evaluation.json`, `knife-synthetic-dev-errors.jsonl`
- `knife-synthetic-val-evaluation.json`, `knife-synthetic-val-errors.jsonl`
- `knife-synthetic-final-test-evaluation.json`, `knife-synthetic-final-test-errors.jsonl`

## Vì sao

35 trong 39 ảnh của split `final_test` trùng (theo nội dung) với dữ liệu huấn luyện. Một model được chấm trên chính ảnh nó đã học sẽ báo precision gần như hoàn hảo và không có gì trong báo cáo trông sai.

## Đã chặn lại bằng gì

`training/evaluate_golden_cctv.py` hiện phát hiện cả ba dạng trùng lặp và hạ trạng thái xuống `LEAKED`, không promotable:

- trùng byte (SHA-256), kể cả sau khi đổi tên tệp;
- trùng ảnh sau khi re-encode/resize/đổi định dạng (perceptual hash);
- trùng ở mức bản ghi — cùng `video_id`, `session_id` hoặc `near_duplicate_group` với dữ liệu huấn luyện, qua `--training-manifest`.

`--allow-training-overlap` chỉ cho phép tính metric để chẩn đoán; trạng thái vẫn là `LEAKED` và `promotable: false`.

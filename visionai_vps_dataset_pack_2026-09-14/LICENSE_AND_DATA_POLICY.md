# License & data policy

1. Raw dataset không được commit vào `bao0969/du-an`.
2. Default downloader không lấy nguồn `noncommercial-research-only`, `research-only-and-restricted`, hoặc `blocked-until-terms-confirmed`.
3. Muốn tải nguồn non-commercial phải truyền `--allow-noncommercial`; việc này chỉ dành cho R&D/benchmark.
4. SPHAR là aggregate mixed-license. Chỉ dùng prefix được repo VisionAI lọc: UT-Interaction (MIT), MEVA (CC BY 4.0), VIRAT Ground (research & commercial).
5. Teacher output từ LocateAnything phải có `proposal_only=true`, không được ghi `ground_truth`.
6. Test/golden set phải tách theo video/session/subject và không được dùng để chọn threshold hoặc pseudo-label.
7. Khi xuất model production, ghi lại: source list, license snapshot, split manifest, git commit, metric và model hash.
8. LocateAnything-3B bản NVIDIA đang được dùng như research teacher; không coi việc dùng model này là cấp phép thương mại cho downstream pipeline.
9. Các nguồn có `blocked-until-terms-confirmed` chỉ là danh mục để nghiên cứu thêm, không được default train production.

Pack này không phải tư vấn pháp lý; trước khi thương mại hóa model cần xác nhận terms của dataset/model tại thời điểm sử dụng.

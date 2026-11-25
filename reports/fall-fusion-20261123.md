# Nhận diện té ngã VisionAI – vòng gộp mô hình

Đợt 23–25/11/2026. Mục tiêu là phát hiện đúng thời điểm trên 90% cú ngã ở tập kiểm tra độc lập. Đánh giá đo riêng số clip sinh hoạt bị báo nhầm. Kết quả dưới đây lấy từ video công khai phát lại ngoại tuyến.

## Dữ liệu

| Nguồn | Huấn luyện | Chọn cấu hình | Kiểm tra | Giấy phép dữ liệu |
| --- | ---: | ---: | ---: | --- |
| GMDCSA-24 và CAUCAFall v5 | 140 | 62 | 55 | CC BY 4.0 |
| ASSIST-IoT | 28 | 0 | 0 | CC BY 4.0 |
| EDF và OCCU | 84 | 28 | 28 | CC BY 4.0 |
| UR Fall, camera 0 | 0 | 0 | 70 | CC BY-NC-SA 4.0 |
| EVIORA-HAR, video chưa cắt | 0 | 0 | 72 | CC BY-NC 4.0 |
| **Tổng video** | **252** | **90** | **225** | |

Vòng bổ sung Essex giữ nguyên 90 clip chọn cấu hình và 225 clip kiểm tra. Nhánh chuyển động và nhánh tích chập thời gian của vòng này huấn luyện trên 300 clip, sau khi thêm 48 đoạn từ năm bản ghi liên tục của một tình nguyện viên ở nhiều bối cảnh. Có 18 đoạn ngã và 30 đoạn sinh hoạt được tách theo mốc của tác giả, ưu tiên chuyển tiếp ngồi và nằm có chủ đích. [Dữ liệu Đại học Essex](https://huggingface.co/datasets/pat2echo/fall-detection-posture-classification)

- Lượt trước dùng các clip GMDCSA-24 và CAUCAFall tách theo người. Một số checkpoint RGB lịch sử đã từng thấy người số 3 của GMDCSA-24 ở giai đoạn huấn luyện hoặc chọn cấu hình. Hai nguồn UR Fall và EVIORA-HAR được giữ riêng xuyên suốt. EDF/OCCU dùng các nhóm người khác nhau giữa ba phần dữ liệu. [GMDCSA-24](https://doi.org/10.5281/zenodo.13354453) · [CAUCAFall v5](https://doi.org/10.17632/7w7fccy7ky.5)
- ASSIST-IoT gồm 7 cú ngã và 21 tình huống sinh hoạt, trong đó có vấp chân, ngồi nhanh và nằm xuống. Mốc ngã được ước lượng từ ảnh lấy mẫu mỗi giây. [ASSIST-IoT](https://doi.org/10.5281/zenodo.8340379)
- EDF và OCCU gồm 140 đoạn RGB từ 20 video nguồn; một nửa chứa cú ngã theo nhãn thời gian của tác giả. EDF cho thấy chuyển động rõ hơn. OCCU có các cú ngã bị giường che một phần. [EDF/OCCU](https://zenodo.org/records/15494102)
- Mỗi cú ngã UR Fall được đếm một lần, dùng camera 0 và đồng hồ theo khung hình trong dữ liệu tác giả. EVIORA-HAR gồm 36 cú ngã do tình nguyện viên thực hiện có kiểm soát và 36 clip sinh hoạt của người lớn tuổi. Chọn một góc theo quy tắc cố định cho mỗi lượt diễn. Mốc ngã EVIORA-HAR ước lượng từ ảnh lấy mẫu mỗi giây. [UR Fall](https://fenix.ur.edu.pl/mkepski/ds/uf.html) · [EVIORA-HAR](https://zenodo.org/records/22239523)
- Thử thêm 80 ảnh tổng hợp tư thế nằm với trọng số thấp trong một mô hình ảnh tĩnh. Các ảnh này không tính vào bảng số video, cũng không dùng cho nhãn chuyển động. Đã kiểm tra gói minh hoạ UMAFall gồm 3 clip ngã và 8 clip sinh hoạt có tiêu đề, biểu đồ và chuyển cảnh dựng sẵn. Các clip minh hoạ UMAFall không đưa vào tập đo. [Simuletic](https://huggingface.co/datasets/Simuletic/fall-detection-dataset) · [UMAFall](https://doi.org/10.6084/m9.figshare.4214283.v8)

## Các mô hình đã thử

- Sáu cấu hình khung xương gồm các mốc Git `84a062f`, `4ad3517`, `3d028b0`, `e677b7d` và hai mô hình logistic và cây tăng cường đã huấn luyện vòng trước. Các mốc Git có cả thay đổi ngưỡng và thay đổi trọng số.
- Các tệp RGB lưu trong Git LFS gồm bản v1 và ba mốc v2, mỗi mốc có `best` và `last`. Mỗi tệp được kiểm SHA-256 trước khi nạp. Bốn tệp ở hai mốc v2 trung gian được lấy trung bình trọng số trong cùng kiến trúc, mỗi bộ trọng số khác biệt tính một lần. Nhánh gộp lấy điểm trung vị của các điểm RGB cũ và đồng thuận khung xương, rồi xét cùng các nhánh ảnh và video mới.
- Huấn luyện thêm bộ phân loại RGB trên đặc trưng R3D-18, mô hình tư thế trên MobileNetV3 hoặc CLIP, mô hình chuyển động quang học, mô hình hình học cơ thể và các mạng tích chập thời gian. Các nhánh đọc chuỗi chỉ dùng ảnh và tư thế đã có tại thời điểm phát hiện. [Torchvision R3D-18](https://docs.pytorch.org/vision/0.26/models/generated/torchvision.models.video.r3d_18.html) · [OpenAI CLIP](https://github.com/openai/CLIP)
- Một thử nghiệm nghiên cứu tách riêng dùng checkpoint D-FINE của Simuletic. Cấu hình chọn trên video cũ bắt 16/25 cú ngã ở nhóm người giữ lại, báo nhầm 3/30 clip và không bắt được cú ngã nào trong 30 clip UR Fall ở cửa sổ đánh giá. Thử Qwen3-VL-2B trên bốn clip validation cho kết quả báo ngã cả bốn clip, gồm hai clip sinh hoạt. [Simuletic D-FINE](https://github.com/Simuletic/fall-detector) · [Qwen3-VL-2B](https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct)

## Cách đo

Tập kiểm tra có 105 cú ngã và 120 clip sinh hoạt. Trong đó hai nguồn độc lập UR Fall và EVIORA-HAR có 66 cú ngã và 76 clip sinh hoạt. Muốn vượt 90% phải bắt ít nhất 95/105 cú ngã trên toàn bộ tập, hoặc 60/66 cú ngã trên hai nguồn độc lập. Một lần bắt đúng cần có tín hiệu từ 0,30 giây trước đến 3 giây sau mốc ngã. Clip thiếu khung xương vẫn nằm trong mẫu số. Mỗi clip sinh hoạt có ít nhất một tín hiệu theo cấu hình đang đo được tính là một clip báo nhầm.

Nhịp khung xương thường là 0,33–0,60 giây và nhịp chậm là 0,60–0,90 giây. Hai nhịp dùng lại cùng clip. Các nhánh video giữ nhịp riêng của từng bộ trích xuất. Các ngưỡng chính được chọn từ tập validation với mức trần 5% clip sinh hoạt báo nhầm và 5% clip ngã báo sớm. Mức báo nhầm có thể lớn hơn khi chuyển sang một nguồn camera khác.

## Kết quả vòng thử mô hình

| Cấu hình | Bắt đúng trên 105 cú ngã | Báo nhầm trên 120 clip sinh hoạt | Bắt đúng trên 66 cú ngã UR Fall và EVIORA-HAR | Báo nhầm trên 76 clip sinh hoạt UR Fall và EVIORA-HAR |
| --- | ---: | ---: | ---: | ---: |
| Chuyển động quang học | 49 | 18 | 25 | 10 |
| Mạng học chuỗi có thêm Essex | 58 | 15 | 32 | 14 |
| Điểm trung bình đặc trưng CLIP và chuyển động | 65 | 18 | 33 | 12 |
| Mạng học chuỗi dùng CLIP và chuyển động | 80 | 26 | 50 | 19 |
| Báo khi một trong ba cấu hình liền trên phát hiện | 92 | 37 | 58 | 29 |
| Gộp ba nhánh và thêm NFD | 95 | 47 | 60 | 36 |
| Nhánh gộp các bản VisionAI cũ | 44 | 25 | 25 | 24 |
| Gộp NFD, ba nhánh mới và toàn bộ nhánh VisionAI cũ | **95** | **50** | **60** | **39** |

Cấu hình cuối bắt 90,5% trên toàn bộ tập và 90,9% trên hai nguồn giữ ngoài huấn luyện. Phép gộp đó được chọn sau khi đã đối chiếu các nhánh trên nhóm video này. Kết quả dùng để chọn cấu hình trước khi khóa toàn bộ trọng số, ngưỡng và quy tắc gộp.

NFD phiên bản 0.1.0 của Darrien Rafael Wijaya dùng Apache-2.0. Thử nghiệm giữ nguyên đầu phân loại và quy tắc hình học của NFD, chuyển 33 khớp MediaPipe của VisionAI sang 17 điểm COCO. Cấu hình riêng NFD bắt 46/105 và báo nhầm 23/120. [Thẻ mô hình NFD](https://huggingface.co/Akihiro2004/NFD)

Tình trạng thiếu điểm tư thế là một nguyên nhân bỏ sót. Trong 30 clip UR Fall chỉ có 18 clip tạo ít nhất hai khung có điểm tư thế trong cửa sổ ngã. 31/36 clip EVIORA-HAR có ít nhất hai khung như vậy. Mạng học chuỗi có Essex bắt cả 6 cú ngã bị che của OCCU và 21/36 cú EVIORA-HAR trên dữ liệu kiểm tra. Hình dáng, góc máy và hậu cảnh làm thay đổi rõ rệt số báo nhầm giữa hai nguồn độc lập.

## Kiểm tra cấu hình đã khóa

Bốn nhánh giữ nguyên trọng số và ngưỡng trước khi chấm UNN-6 và nhóm EVIORA-HAR mới. Quy tắc báo hợp nhất giữ nguyên từ lần chạy đầu. UNN-6 dùng toàn bộ 36 clip RGB công khai, gồm 18 cú ngã và 18 clip ngồi, nằm hoặc cúi xuống. Nhóm EVIORA-HAR mới chọn 18 cú ngã và 18 clip sinh hoạt từ 12 người chưa xuất hiện trong nhóm kiểm tra trước. Mốc ngã được xem trên ảnh lấy mẫu mỗi nửa giây. Một clip mở đầu khi người đã ở tư thế ngã. Clip đó được tính vào mẫu số với mốc bắt đầu là 0 giây. [UNN-6](https://zhemingzuo.github.io/projects/UNN-6/index.html) · [EVIORA-HAR](https://zenodo.org/records/22239523)

| Cấu hình đã khóa | UNN-6 bắt đúng | UNN-6 báo nhầm | EVIORA-HAR mới bắt đúng | EVIORA-HAR mới báo nhầm | Tổng bắt đúng | Tổng báo nhầm |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Bốn nhánh | 16/18 | 7/18 | 15/18 | 6/18 | 31/36 (86,1%) | 13/36 |
| Bốn nhánh và toàn bộ nhánh VisionAI cũ | 16/18 | 8/18 | 16/18 | 6/18 | 32/36 (88,9%) | 14/36 |

Phiên bản gộp cần bắt thêm ít nhất một cú ngã trong 36 clip mới để vượt 90%. Hai cú ngã bị bỏ sót trên UNN-6 đều thuộc nhóm bị che khuất. Trong bảy báo nhầm của cấu hình bốn nhánh trên UNN-6, sáu clip là chủ động nằm xuống và một clip là chủ động ngồi xuống. Những phép thử này chưa xác nhận mức trên 90% ngoài vòng chọn cấu hình.

## Huấn luyện lại với động tác dễ nhầm

Hai mô hình học chuỗi được tập lại trên 300 clip với trọng số gấp ba cho 77 clip sinh hoạt có nhãn ngồi, nằm, ngủ, quỳ hoặc giữ tư thế nằm yên. Các ngưỡng giữ tiêu chí chọn trên 90 clip validation. Nhánh dùng CLIP và chuyển động bắt 28/36 cú ngã trên hai nhóm đã xem và báo nhầm 8/36 clip sinh hoạt khi chạy riêng. Nhánh MobileNet bắt 18/36 và báo nhầm 8/36.

Khi thêm nhánh CLIP vào cấu hình đầy đủ, bộ gộp bắt 33/36 cú ngã (91,7%) và báo nhầm 14/36 clip. Cú ngã bắt thêm thuộc góc quay bị che khuất. Kết quả 91,7% dùng để chọn phiên bản kế tiếp. Cấu hình sáu nhánh được khóa và lưu SHA-256 trước khi lấy nhóm EVIORA-HAR tiếp theo.

## Xác nhận trên 20 người mới

Nhóm cuối gồm 30 cú ngã và 30 clip sinh hoạt của 20 người chưa xuất hiện trong hai nhóm EVIORA-HAR trước. Trình chấm xác minh SHA-256 của trọng số và cấu hình đã khóa trước khi chạy. Toàn bộ 60 clip được đưa vào phép đo. [EVIORA-HAR](https://zenodo.org/records/22239523)

| Góc quay | Cú ngã bắt đúng | Clip sinh hoạt báo nhầm |
| --- | ---: | ---: |
| Nhìn rõ | 12/15 | 0/15 |
| Bị che | 11/15 | 11/15 |
| **Tổng** | **23/30 (76,7%)** | **11/30 (36,7%)** |

Nhánh lịch sử bắt thêm hai cú ngã so với bốn nhánh đã khóa ở vòng trước, đồng thời báo nhầm thêm ba clip. Nhánh CLIP có trọng số mới không bổ sung cú ngã nào cho phép gộp ở nhóm cuối. Mốc trên 90% chưa lặp lại trên nhóm người mới. Mô hình vẫn ở bước đánh giá ngoại tuyến. Bài thử không đo tỷ lệ báo nhầm theo giờ hoặc từ webcam UGREEN.

Đối chiếu sau khi mở kết quả cho thấy thêm ba mô hình học chuỗi đã huấn luyện đưa cùng tập lên 28/30 cú ngã (93,3%) và vẫn báo nhầm 11/30 clip sinh hoạt. Kết quả này được dùng để chọn phép gộp chín nhánh. Phép gộp đó được khóa trước khi lấy video của năm người thực hiện té ngã còn lại của EVIORA-HAR cùng năm người sinh hoạt chưa xuất hiện trong các đợt trước.

## Kết quả giữ lại của cấu hình chín nhánh

| Góc quay | Cú ngã bắt đúng | Clip sinh hoạt báo nhầm |
| --- | ---: | ---: |
| Nhìn rõ | 9/9 | 0/9 |
| Bị che | 4/6 | 4/6 |
| **Tổng** | **13/15 (86,7%)** | **4/15 (26,7%)** |

Hai cú ngã bỏ sót và bốn clip báo nhầm đều thuộc góc bị che. Nhóm cuối gồm 30 clip và 10 người mới. Bốn nhóm EVIORA-HAR không trùng người, tổng cộng 33 người thực hiện ngã và 33 người sinh hoạt. Đợt thử dùng 387 clip kiểm tra khác nhau qua các lượt. Các lượt dùng cấu hình khác nhau nên từng nhóm được báo riêng. Mốc trên 90% chưa được xác nhận khi chấm cấu hình cuối trên video mới. [EVIORA-HAR](https://zenodo.org/records/22239523)

Phép đo cuối giữ nguyên quy tắc khóa trước khi tải nhóm cuối. Hai nguồn thay thế được kiểm tra thêm là Le2i qua nguồn tải được trích trong nghiên cứu và FallVision qua Harvard Dataverse. Các yêu cầu tải thử trả về HTTP 404 và 403 tương ứng. Các kết quả trên chỉ dùng nguồn có thể tải và đối chiếu được. [Nguồn Le2i trong nghiên cứu](https://www.mdpi.com/2079-9292/15/22/5376) · [FallVision](https://doi.org/10.7910/DVN/75QPKK)

## Tái lập

- Dùng `scripts/export-fall-pose-traces.mjs` để phát lại sáu cấu hình khung xương. `training/cache_fall_legacy.py` tạo điểm theo thời gian từ Git LFS, còn `training/cache_fall_video.py`, `training/cache_fall_posture.py` và `training/cache_fall_semantics.py` tạo đặc trưng ảnh hoặc video. Dữ liệu nguồn và manifest có mã kiểm tra lưu ở thư mục huấn luyện trên máy.
- Chạy lần lượt `training.evaluate_fall_fusion` với `--phase fit` và `--phase test`. Hai script `training.train_fall_tcn` và `training.evaluate_fall_flow` huấn luyện và đo đầu ra theo clip. `training.measure_fall_union` đối chiếu quyết định hợp nhất trên cùng ID và từ chối dữ liệu thiếu clip hoặc không khớp nhãn.
- Báo cáo JSON lưu quyết định theo clip và cấu hình thực tế. Tệp trọng số đi kèm chỉ dùng cho thử nghiệm ngoại tuyến. Con số này chưa đo hiệu năng webcam UGREEN, độ trễ trên bản desktop, cảnh báo sai theo giờ, nhận diện người trong nhóm hay đường gửi cảnh báo.

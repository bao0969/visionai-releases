# Dataset sources đã rà soát cho VisionAI

| Nguồn | Tier | Mục tiêu | License/policy | Ghi chú |
|---|---|---|---|---|
| [FPI-Det](https://github.com/KvCgRv/FPI-Det) | `core` | phone, phone_use, hard_negative_phone | MIT | 22,879 images; 39,534 annotations |
| [Consented Activities of People (CAP) - handheld validation subset](https://github.com/visym/cap) | `core` | phone_use, activity, person_tracking | CC BY 4.0 | 0.9 GB validation archive |
| [Consented Activities of People (CAP) - full clip set](https://github.com/visym/cap) | `huge` | activity_pretraining, phone_use | CC BY 4.0 | 288 GB classification clips (386 GB padded variant also exists) |
| [SPHAR license-filtered subset](https://github.com/AlexanderMelde/SPHAR-Dataset) | `core` | fight_or_hit, kick, posture, running, walking | mixed; downloader accepts UT-Interaction/MIT, MEVA/CC BY 4.0, VIRAT Ground/research&commercial only | Filtered subset from a 7,759-video / 6.2 GB mixed-license dataset |
| [Weapon Detection Open Data](https://github.com/ari-dasci/OD-WeaponDetection) | `core_optional` | knife, gun, weapon_hard_negatives | CC BY-SA 4.0 | Full archive size varies by mirror |
| [D-Fire](https://github.com/gaia-solutions-on-demand/DFireDataset) | `core` | fire, smoke | CC0 1.0 for the collection; upstream README also links surveillance videos | 21k+ images; YOLO annotations |
| [GMDCSA24 fall dataset v2.0](https://github.com/ekramalam/GMDCSA24-A-Dataset-for-Human-Fall-Detection-in-Videos) | `core` | falling, fallen | dataset record/repo terms must be rechecked before commercial redistribution | Zenodo v2.0 archive about 1.1 GB |
| [Human Activity v3 (Roboflow source referenced by AdnanSattar/human_activity_detection)](https://github.com/AdnanSattar/human_activity_detection) | `extended` | loitering, cleaning, mopping, working, sleeping | CC BY 4.0 stated by the GitHub wrapper for the Roboflow dataset | 2,291 images; 23 classes; severe class imbalance reported by wrapper repo |
| [Out the Window (OTW)](https://github.com/stresearch/otw) | `large` | talking_on_phone, texting_on_phone, entering, exiting, carrying | CC BY 4.0 | 48 GB; 5,668 activity instances |
| [TsetFall](https://github.com/ppgia-unifor/TsetFall_dataset) | `manual` | falling, fallen, hard_negative_fall, posture | GPLv3 repository terms; dataset-use implications should be reviewed before model distribution | Requires form/decoding key |
| [RetailS](https://github.com/TeCSAR-UNCC/RetailS) | `research_manual` | shoplifting, concealment, pose_anomaly | No LICENSE file found in the GitHub repo during review | Nearly 20M normal frames plus staged/authentic shoplifting; pose-only |
| [University of Seville real CCTV gun dataset](https://github.com/Deepknowledge-US/US-Real-time-gun-detection-in-CCTV-An-open-problem-dataset) | `research` | gun_research, weapon_benchmark | CC BY-NC 4.0 | Real CCTV mock-attack set: 3 cameras, 5,149 frames annotated at 2 FPS |
| [RWF-2000](https://github.com/mchengny/RWF2000-Video-Database-for-Violence-Detection) | `research_unavailable` | violence, fight | No modification/redistribution/commercial use without SMIIP Lab approval | 2,000 clips / 300k frames described by authors; raw videos currently unavailable from official repo |
| [XD-Violence / XDVioDet](https://github.com/Roc-Ng/XDVioDet) | `research_manual` | violence, anomaly | No clear dataset license found in reviewed README | Official repo distributes code/features via project site |
| [CCTV Smoking Detection dataset described by irtiza1999](https://github.com/irtiza1999/CCTV_Smoking-Detection) | `manual` | smoking | No LICENSE or dataset download found in reviewed repo | README reports 2,708 raw CCTV images / 8,124 after augmentation |
| [Simuletic CCTV Knife sample](https://github.com/Simuletic/cctv-knife-detection-dataset) | `synthetic_supplement` | knife_supplement | CC BY 4.0 | 114 annotated sample images |
| [Project Sentinel weapon source index](https://github.com/Apex-05/Project_Sentinel) | `source_index` | weapon_source_discovery, dataset_cleaning_reference | Mixed per upstream; project itself does not redistribute images | Project reports 13,384 train / 2,987 val / 3,639 held-out test |

## Quy tắc lựa chọn

Core ưu tiên dữ liệu có góc camera gần CCTV/security, có annotation rõ, hoặc có license tương đối dễ dùng. Research/manual không được tự động trộn vào production corpus. `commercial_policy` trong JSON là gate kỹ thuật, không phải tư vấn pháp lý.

## Nguồn rất lớn

CAP full (288/386 GB) và OTW (48 GB) không nên tải trong giờ GPU trả tiền nếu chưa pre-stage. Dùng CAP validation 0.9 GB + SPHAR filtered + FPI/GMDCSA/D-Fire trước để có vòng train đầu nhanh.

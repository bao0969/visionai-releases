# Shared COCO detector: YOLOv8n → YOLO26n (2026-10-08)

`public/models/coco/model.onnx` answers for people (class 0: posture box fallback, crowd, intrusion,
knife person crops) and phones (class 67: `sitting_phone`). It was YOLOv8n. It is now Ultralytics
YOLO26n, exported with `end2end=False` so the tensor is the same `[1,3,640,640] → [1,84,8400]` and
`app/vision-base.ts` decodes it unchanged (the app runs its own NMS). 9,930,307 bytes,
SHA-256 `2adf704e9c4e867618420304012d0c5bd545f4b488a512b1050e1c91d1d9195f`. Licence: AGPL-3.0, as
YOLOv8n was. The phone threshold moves 0.22 → 0.25 (`COCO_PHONE_THRESHOLD`); person stays 0.30.

No camera was available (the Imou camera is offline), so nothing here is a deployment-camera number.

## People and phones, dashboard pipeline

`training/evaluate_coco_candidates.py`: frames downscaled to 960 px, letterboxed to 640, decoded per
class with the app's allowlist and NMS 0.45. COCO val2017: 1,214 images (every non-crowd phone image,
600 with people, 400 with neither); none of these models trained on val2017. OD-WeaponDetection
Sohas: 1,500 frames of people holding a phone, knife, pistol, purse, bill or card.

| model @ threshold (person / phone) | COCO person recall, medium+large | false person boxes / image | COCO phone recall | COCO no-phone images with a phone box | Sohas held phones found | Sohas frames holding something else with a phone box |
| --- | --- | --- | --- | --- | --- | --- |
| YOLOv8n 0.30 / 0.22 (before) | 83.8% | 0.30 | 38.2% | 1.0% | 76.2% | 32.3% |
| YOLO11n 0.30 / 0.22 | 84.5% | 0.26 | 40.1% | 1.0% | 82.3% | 38.5% |
| YOLO26n 0.30 / 0.22 | 84.9% | 0.22 | 37.0% | 0.4% | 87.2% | 37.1% |
| **YOLO26n 0.30 / 0.25 (shipped)** | **84.9%** | **0.22** | 35.5% | ≤ 0.4% | **85.9%** | 35.8% |

On Sohas, YOLO26n's whole precision/recall curve lies above YOLOv8n's: at the old operating point's
false rate (32.3%) it finds 83.0% of held phones against 76.2%, at ~15% false 71.3% against 62.7%.
0.25 trades 3.5 points of held-confuser false boxes for 9.7 points of held-phone recall; COCO's small,
in-scene phones lose 2.7 points with fewer false boxes.

## Posture on POLAR (production `fusePosture`, 7,065 test images)

| detector | sit → sitting | stand → sitting | accuracy on decided | coverage |
| --- | --- | --- | --- | --- |
| YOLOv8n | 77.9% | 9.0% | 91.0% | 81.7% |
| YOLO26n | 74.5% | 8.0% | 91.4% | 79.8% |

Fewer standing people read as sitting, slightly fewer sitting people found (YOLO26n's boxes are
clipped at the frame edge more often: 561 vs 433). `sitting_phone` needs both a sitting owner and a
phone: on these two sets the product of the rates is 0.745 × 0.859 = 0.640 against 0.779 × 0.762 = 0.594.

## Runtime

Same `onnxruntime-web/webgpu` bundle as the app, Chrome on this laptop's iGPU, identical input:
outputs match CPU onnxruntime within 5e-6 on class scores; p50 45.7 ms against 55.1 ms for YOLOv8n.
In the dashboard (local `next start`, a COCO frame as the camera): WebGPU, person 87%, cycle p50 89 ms,
inference p95 97 ms, no errors; the knife worker ran alongside (52 scans, 0 errors).

## Rollback

Restore `public/models/coco/model.onnx` and the `phone`/`posture` `sha256`/`bytes` in
`public/models/manifest.json` from `71ef2c4`, set `COCO_PHONE_THRESHOLD` to 0.22 and bump
`MODEL_ASSET_VERSION`.

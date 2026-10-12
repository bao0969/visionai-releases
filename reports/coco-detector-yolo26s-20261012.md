# Shared COCO detector: YOLO26n → YOLO26s, and hand joints decide "held" (2026-10-12)

The owner asked for better recognition without per-call cost after three
knife fine-tunes on 91 office frames traded camera accuracy against public
accuracy (PROJECT_STATUS.md, 2026-10-12). Two free changes were measured and
shipped; a third was measured and dropped.

## 1. YOLO26s replaces YOLO26n

`public/models/coco/model.onnx` (people for posture, crowd, intrusion, knife
crops and pose targets; phones for `sitting_phone`) is now Ultralytics YOLO26s,
exported with `end2end=False` so the tensor is unchanged:
`[1,3,640,640] → [1,84,8400]`, decoded by app/vision-base.ts as before.
38,279,480 bytes, SHA-256 `4aa95db2bd9d72e5fc1740b4a93e18dfcf0d773b8e872d598a6651675f9d37a9`,
AGPL-3.0 like the model it replaces. `training/evaluate_coco_candidates.py`,
same data as the 2026-10-08 swap: COCO val2017 1,214 images (every non-crowd
phone image, 600 with people, 400 with neither), OD-WeaponDetection Sohas 1,500
frames of people holding a phone, knife, pistol, purse, bill or card.

Thresholds were chosen on COCO so the false rate matches YOLO26n at its
production thresholds: person 0.30 → **0.35**, phone 0.25 → **0.45**.

| at matched false rate | YOLO26n (before) | YOLO26s (shipped) | YOLO11s |
| --- | --- | --- | --- |
| COCO person recall, all | 63.8% | **71.2%** | 68.0% |
| COCO person recall, medium + large | 84.9% | **88.3%** | 87.2% |
| COCO no-person images with a person box | 3.2% | 3.2% | 2.9% |
| COCO phone recall | 35.5% | **47.0%** | 39.3% |
| COCO no-phone images with a phone box | 0.4% | 0.4% | 0.4% |
| Sohas held phones found | 85.9% | 82.8% | 85.4% |
| Sohas frames holding another object with a phone box | 35.8% | **20.6%** | 30.5% |

Runtime, measured in Chrome on this PC's iGPU with the app's
onnxruntime-web 1.27 WebGPU bundle (random 640x640 input, 30 runs after 5
warm-up): YOLO26n p50 55 ms, YOLO26s p50 **109 ms** (p90 112 ms). The
dashboard cycle goes from roughly 90 to roughly 145 ms on WebGPU; alerts
confirm over 1.5 s, so that is still several scored frames per window. On a
machine without WebGPU the CPU path is about twice as slow as before (ORT CPU:
230 → 470 ms with other jobs running). The model download is 38 MB instead of
10 MB, once per browser (versioned by `MODEL_ASSET_VERSION`).

In the deployed dashboard (production 4ca42b3, a synthetic camera with no
people so no alert could fire): WebGPU, 4.4 FPS, cycle p50 138 ms / p95 160
ms, inference p95 158 ms, no console errors. The diagnostics line's inference
ceiling moves from 140 to 200 ms (`lib/perf/budget.ts`), which YOLO26n met and
YOLO26s would breach on every healthy run.

### On the office camera

396 frames captured off the Imou SD stream on 2026-10-12, at each model's
threshold: YOLO26s finds 1,058 person boxes against 957, and puts a phone box
on 4 frames against 31. Most of YOLO26n's 31 are knife blades (the grey-hoodie
holds at 09:09 and 09:24-09:25 ICT). The three frames where a phone really is
held low over the keyboard (09:27:02-04) get no phone box from either model:
**phone recall on this camera is still unmeasured**, there are not enough real
phone frames.

All four "Cảnh báo ngồi cầm điện thoại" alerts whose images were checked
(08:57:15, 08:57:35, 08:57:57, 08:58:27 ICT) show a knife blade, not a phone:
YOLO26n scored those blades 0.16-0.62 as a phone. YOLO26s scores them 0.41,
0.14, none and 0.21, all under 0.45. That reverses the reading of the morning
in 2bfb27a, which took the overlapping "Dao" boxes for phones misread as
knives and dropped a knife box covered by a phone box of equal or higher
score. That guard could discard a real knife, and is removed in this change;
the ceiling fix from the same commit stays.

### Posture on POLAR (production `fusePosture`, test split)

| detector | sit → sitting | stand → sitting | accuracy on decided | coverage | clipped person boxes |
| --- | --- | --- | --- | --- | --- |
| YOLO26n | 74.5% | 8.0% | 91.4% | 79.8% | 561 |
| YOLO26s | **77.4%** | **7.6%** | **92.0%** | **80.7%** | 344 |

`training/polar_posture_extract.py` + `scripts/score-polar-posture.ts`, same
7,065 images as the 2026-10-08 swap. `sitting_phone` needs a sitting owner and
a phone, so both halves of that alert improve.

Rollback: restore `public/models/coco/model.onnx` and the `phone`/`posture`
`sha256`/`bytes` in `public/models/manifest.json` from the commit before this
one, set `COCO_PERSON_THRESHOLD` 0.30 and `COCO_PHONE_THRESHOLD` 0.25, and bump
`MODEL_ASSET_VERSION`.

## 2. Hand joints decide "held" (lib/ai/hand-evidence.ts)

The pose worker already measured both wrists and three finger points per
hand for every tracked person; only hips and legs were read. Now a visible
hand point within 0.10 person-heights of a phone or knife makes it held (even
outside the box rule's reach region), both hands visible and at least 0.30
person-heights away makes it not held, and anything else leaves the box rule
in charge. Hands are trusted for 1.5 s after a pose run (posture verdicts for
3.5 s), because hands move faster than posture changes.

Measured offline with MediaPipe pose (same crop as the worker) and the
production association:

- Office camera, 91 hand-labelled knife boxes (sessions A and B): held
  34 → **55**; one real knife demoted.
- Office camera, 64 knife-v2 false boxes >= 0.20 in the same frames: held
  8 → 9. Both hands are rarely visible together at this desk-level angle, so
  `away` seldom fires; the ceiling guard from 2bfb27a stays.
- Sohas, 200 phone and 100 no-phone frames at 640 px: real phones held 87/168
  before and after, false phones held 36 → 37. Half the real phones are in
  close-ups with no person detected at all, which no association can fix.

So hands help knives held away from the torso and leave phones unchanged.

## 3. Measured and dropped: scanning person crops for phones

`training/evaluate_phone_crops.py` replays the knife worker's person-crop scan
for phones at the Imou SD resolution (640 px, crop enlarged at most 1.6x). At
equal false rate it found 4.6 points more small COCO phones (35.5% → 40.1% at
0.4% of phone-free images) and slightly fewer Sohas held phones (86.3% →
85.4%). With YOLO26s each extra crop costs ~110 ms of GPU time, more than the
gain is worth. Not shipped. The script also emulates HD crops, but none of the
test images are larger than 640 px, so the HD case is not measured.

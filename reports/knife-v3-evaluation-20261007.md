# knife-v3 fine-tune: not better than knife-v2, not promoted (2026-10-07)

**Verdict: `NOT_BETTER`. knife-v2 stays in production; no weight or manifest change.**

## What was tried

knife-v2 missed both knife holds witnessed on the office camera on 2026-10-05 (score 0.01-0.05). The
knife was large, upright, close to the lens. v2 was trained mostly on small Sohas knives and 305 Open
Images photos, so v3 fine-tuned v2's `best.pt` on more large and hand-held knives:

| added to v2's data | train | val | test |
|---|---|---|---|
| Open Images V7 *train* knife images (all 696 usable; only 5 have a hand box) | 561 | 74 | 61 |
| COCO 2017, knife box overlapping a person box | 1,368 | 132 | 63 (val2017) |
| COCO 2017 hard negatives: person + phone/cutlery/scissors/remote/office desk objects, no knife | 1,342 | 158 | 300 (val2017) |
| Simuletic synthetic CCTV sample | 99 | 15 | - |

v2's own data keeps v2's split: 3,925 of the 4,041 local OD-WeaponDetection images are byte-identical
to v2 records (matched by SHA-256), 2 more inherit their group's split. Test images within 2 dHash bits
of any v2 or v3 training image were dropped (1). Leakage check on test: clean.

A first run without the COCO negatives was stopped after one epoch: it raised false knives on the
office camera's fluorescent ceiling-light strips (4 of 16 office frames). The hard negatives removed that.

Training: CPU only (i5-1235U, ~5 s per batch of 16, ~37 min per epoch), 10 epochs, SGD lr 0.003,
`training/configs/knife-v3-cpu.yaml`. Best epoch 9 (val mAP50 0.445; 0.366 after epoch 1). Exported ONNX `[1,3,512,512] -> [1,5,5376]`, 12,204,801 bytes,
SHA-256 `9eecd2caf59d7f85a230605a23ad0f49561749f50fdc862acc893b699c3e67f4` (kept outside the repo).

## Held-out test (1,162 images: 690 with a knife, 472 without), dashboard pipeline

Threshold for v3 chosen on val to match v2's false-knife rate at the production 0.20 (v3: 0.30).

| model @ threshold | knife images found | web | lab | Open Images (v1/v2 test) | OI train slice | COCO at hand | large >= 2% | small 0.5-2% | tiny < 0.5% | negatives with a false knife |
|---|---|---|---|---|---|---|---|---|---|---|
| **knife-v2 @ 0.20 (production)** | **287/690 (41.6%)** | 35.8% | 98.3% | 62.9% | 50.8% | 1.6% | 31.2% | 46.6% | 34.8% | **25/472 (5.3%)** |
| knife-v2 @ 0.30 | 264/690 (38.3%) | 31.8% | 98.3% | 59.7% | 45.9% | 1.6% | 28.3% | 43.4% | 33.7% | 14/472 (3.0%) |
| knife-v3 @ 0.30 (val-chosen) | 257/690 (37.3%) | 24.6% | 94.7% | 80.6% | 68.9% | 1.6% | 34.6% | 30.1% | 32.6% | 15/472 (3.2%) |
| knife-v3 @ 0.20 | 295/690 (42.8%) | 31.8% | 96.5% | 83.9% | 73.8% | 1.6% | 39.2% | 37.4% | 33.7% | 34/472 (7.2%) |

At the same false-knife rate v3 finds about as many knife images as v2 (37.3% vs 38.3%). It is better
on large knives in photographs (Open Images +17-21 points, large knives +6 points) and worse on the
video frames that are closest to a camera (web -7 points, small knives -13 points). COCO knives held
while cutting or eating stay near 0 for both. The comparison gate fails on lab and web.

## Office camera frames (indicative only: overlay screenshots, no reviewed labels)

| | witnessed hold 1 | witnessed hold 2 | `frame-0004` (probable hold, see below) | 8 frames without a knife |
|---|---|---|---|---|
| knife-v2 | < 0.10 | < 0.10 | < 0.10 | 0 above 0.20 |
| knife-v3 | < 0.10 | < 0.10 | < 0.10 | 0 above 0.20 |

Scores count only detections overlapping the knife; also tried horizontally flipped. Across all 10
epochs no checkpoint scored a witnessed knife above 0.11.

`imou-review-2026-10-05/frame-0004.jpg` (identical to `frame-0005`), captured 08:27:07, shows the same
grey-hoodie person holding a white blade upright: a third probable miss, earlier filed as "no knife".

## New finding about production knife-v2

At 0.20, v2 raises a false knife on 21 of 300 COCO images of people with phones, cutlery, remotes or
office desks (7%). That fits the unconfirmed knife candidates counted on the live office camera on
2026-10-05 (e.g. 76 candidate scans, 22 confirmed, 0 attached to a person).

## Correction

The evaluator's `at_production_threshold` block is fixed at 0.45 (the v1 constant); a `--threshold`
value is reported elsewhere. Figures quoted in chat on 2026-10-07 as "v2 at 0.20: 32.8% found, 1.1%
false" were the 0.45 figures. The table above takes every row from the per-threshold sweep.

## Conclusion

Public photos of knives do not teach this model the office camera's close, blurred, upright blade.
More public data moves the trade-off between photos and video, not the camera misses. The next step is
labelled frames from the deployment camera: knives held at several distances and angles, and confusers
(phones, pens, ceiling lights), recorded as separate sessions so a whole session can be held out.

Rerun: `training/prepare_knife_v3_dataset.py` (docstring has the command), then train with
`training/configs/knife-v3-cpu.yaml` from v2's `best.pt` and score with
`training/evaluate_knife_candidates.py`. Data licences: `ATTRIBUTION.md` in the built dataset; COCO
images keep their Flickr licences, some non-commercial.

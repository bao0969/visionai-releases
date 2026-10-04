# knife-v2 evaluation, 2026-10-04

Trained on a free Kaggle T4 with `training/knife_v2_kaggle.ipynb` (commit `19b76ee` scripts), version "knife-v2 train lan 2". YOLOv8n-oiv7, 512 input, early stop at epoch 106 (best epoch 81, 0.82 h). Exported ONNX: `[1,3,512,512] -> [1,5,5376]`, opset 17. The model and every report below are in that Kaggle run's output (`knife-v2-results.zip`); no weight was committed and `public/models/manifest.json` is unchanged.

## Data and split

`training/prepare_knife_v2_dataset.py`, `--lab-policy split`. Open Images selected with knife-v1's rule and seed (its 162-image test split is rebuilt unchanged); OD-WeaponDetection Sohas YOLOv5 (5,859 labelled images, publisher split ignored because it leaks recordings) plus 80 Knife_detection images that are not copies of Sohas frames. Groups merge only on dHash copies (<= 2 bits); whole groups go to one split.

| split | images | with a knife | negatives (handled objects / Open Images confusers) | knife boxes < 0.5% of frame |
|---|---|---|---|---|
| train | 4,222 | 1,027 | 3,195 | 149 |
| val | 1,151 | 611 | 540 | 0 |
| test | 1,142 | 955 | 187 | 52 |

Test holds 112 lab frames (one unseen camera position of the dataset authors' room), 868 web frames and Open Images' 162. Leakage check on test: no shared group, no byte-identical file, no dHash copy; 34 test frames are 3-6 bits from a training frame (same plain walls), reported, not treated as copies.

## Result on test (thresholds fixed on val)

v2's threshold was chosen on val as the lowest one whose false-knife image rate on val negatives does not exceed v1's at 0.45: **0.20**. On val, v1 at 0.45 raised a false knife on 68/540 negatives (12.6%); v2 at 0.20 on 15/540 (2.8%).

| model | threshold | knife images found | lab | web | Open Images | tiny < 0.5% | small 0.5-2% | large >= 2% | negatives with a false knife | box P / R |
|---|---|---|---|---|---|---|---|---|---|---|
| knife-v1 | 0.45 | 52/955 (5.5%) | 2.7% | 1.2% | 64.5% | 0.0% | 3.1% | 8.0% | 9/187 (4.8%) | 63.9% / 6.2% |
| knife-v2 | 0.45 | 248/955 (26.0%) | 98.7% | 17.3% | 53.2% | 76.9% | 36.9% | 16.2% | 2/187 (1.1%) | 79.1% / 25.3% |
| knife-v2 | **0.20** | **327/955 (34.2%)** | **98.7%** | **26.2%** | **62.9%** | **86.5%** | **45.0%** | **24.1%** | **4/187 (2.1%)** | 71.8% / 33.3% |

False knives on test negatives by object in hand, selected thresholds: v1 card 2/15, Open Images confusers 7/100, others 0; v2 Open Images confusers 4/100, all handled objects (phone 46, purse 13, card 15, pistol 9, bill 4) 0.

Gate (`evaluate_knife_candidates.py`): **CANDIDATE_BETTER** — lab and web recall improve, Open Images recall within 5 points (62.9% vs 64.5%), false-knife rate not higher.

## What this does and does not show

- Held knives at surveillance scale went from essentially undetected (v1: 0 of the tiny boxes, 2.7% of lab frames) to detected. That is the failure the 2026-10-03 audit found, and it is fixed on this data.
- **The 98.7% lab figure is in-scene, not general.** All Sohas lab frames come from one room, one small set of people and knives; test is an unseen camera position in that room. Expect much lower on another room. Web frames (other people, scenes, lighting) are the more honest number: 26.2% of knife images, still low.
- **Not a deployment-camera benchmark.** Promotion still needs a golden set from the Imou/office camera scored with `training/evaluate_golden_cctv.py --training-manifest training_groups.json`.
- OD-WeaponDetection is CC BY-SA 4.0. Whether ShareAlike reaches the trained weights must be decided before shipping v2 commercially.

## Next

1. Record the golden set (staged knife / phone / purse / card holds at 2-6 m on the deployment camera) and score v1 and v2 on it.
2. If v2 holds up there: replace `public/models/knife/model.onnx` with the run's `knife-v2.onnx` and the knife entry with `manifest-knife-entry.json` (threshold 0.20), then run `pnpm run models:verify`.
3. Add web-style CCTV knife data (more scenes and people) before a v3; the web slice is where v2 is weakest.

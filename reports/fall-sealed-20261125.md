# Fall detection on a sealed public test — 2026-11-25 (NOT ACHIEVED)

Goal (owner): fall recall **> 90%** on an independent test never used for any
choice, with false-alarm clips **< 2%**, measured with the shipped VisionAI
pipeline. Protocol, written and committed before training and amended before
the test was opened: `reports/fall-sealed-protocol-20261125.md` (`a9eb0b7`,
amendment `00da137`). Branch `claude/optimistic-pascal-e6fk3v`; **nothing here
is on `main` or in production**, and no real alert was enabled.

## Result

| Sealed test (opened once, after `904764b`) | Falls caught | False clips |
|---|---:|---:|
| Shipped runtime `ba9fcdb` (model `e64e85…`, threshold 0.95) | 15/43 (34.9%) | 4/40 (10%) |
| Candidate `904764b` (same model and threshold, new rule) | **26/43 (60.5%)** | **6/40 (15%)** |
| Target | > 90% | < 2% (0 of 40) |

Per source (candidate): Shreeya test groups 8/13 (all 13 scorable); UR Fall
camera 0 18/30 falls (26 scorable), 6/40 ADL false (`adl-30, 31, 34, 35, 38,
40`). Fall clips without any skeleton count as missed (4 UR Fall clips).
Event timing on UR Fall (published per-frame onsets): first fall event within
[onset − 0.5 s, onset + 3 s] 7/30 shipped → **18/30 candidate**, **0 early
alarms** for both; median delay 1.53 s → 1.07 s.

The candidate catches more falls but also raises more false alarms on UR Fall's
daily activities. **It is not a release candidate** and was not merged.

## Data (public; manifests in `behavior-dataset/manifests-sealed/`, media not committed)

| Source | Licence / use | Train | Val | Test |
|---|---|---|---|---|
| CAUCAFall v4 | CC BY 4.0 | 30 falls, 30 other | 20 falls, 20 other | – |
| GMDCSA-24 | MIT / CC BY 4.0 | 41 falls, 39 ADL | 36 falls, 42 ADL | – |
| SPHAR subset, Running Posture | per source | negatives | negatives (val + old test) | – |
| Shreeya Tapaswi Fall-Detection-Dataset (59 falls) | CC BY 4.0 | 29 (27 with onset) | 17 | **13** |
| UR Fall Detection, camera 0, RGB half | CC BY-NC-SA 4.0, eval only | – | – | **30 falls, 40 ADL** |
| FALL DATABASE (Zenodo 3886586) | research only | – | – | dropped: depth images only, no RGB |

Validation = 73 fall clips, 325 non-fall clips (153 of them have no scorable
skeleton, mostly tiny SPHAR people). Shreeya groups are recording sessions;
actors can recur across groups (no person ids). Onsets of unlabelled Shreeya
train/val clips were estimated from the pose stream; test clips were not touched.

## What was tried (validation only; numbers are falls caught / 73 at <= 2% false clips)

| Attempt | Result |
|---|---|
| Shipped runtime and model (baseline) | 40/73, 3/325 false |
| Retrain logistic model with the new train data (lie-down weight 5) | 35/73 |
| Gradient boosting (HGB), with/without post-fall labels | 28/73, 34/73 |
| Rule variants on the shipped model (sim) — best: motion **or** upright→down posture transition, one scoring | **49/73 sim, 48/73 exact runtime, 6/325** (chosen) |
| Posture transition alone, no classifier | 54/73 only at 30+ false clips |
| Fall-physics features (rotation, head/hip drop, height collapse, final pose), LR/HGB | clip AUROC 0.90–0.92, 27–45/73 |
| Own-person-only binary fall model (no partner features) | AUROC 0.92, 39–40/73 |
| Pose-sequence representation (9 steps x 29) with MLP / HGB, rotation/scale/mirror augmentation | AUROC 0.92–0.93, 35–49/73 |
| 10 Hz skeletons instead of 3 Hz (HGB base+physics) | AUROC 0.949, 45/73 |
| Minimum person size before scoring falls | 48 → 50/73 |

Every model family plateaued around clip AUROC 0.92–0.95 and about two thirds
of validation falls at the 2% cap. The upper bound of ranking clips by the
shipped model's best window is 48/73 at the cap. Misses split between no or
broken skeletons (CAUCAFall IR subjects, short Shreeya clips), crowded scenes
(a helper next to the faller), and falls whose score stays low; false alarms
come from deliberate lying down, exercise and people bending into cars.

## What blocks > 90% / < 2%, and what could move it

1. **Hard negatives are scarce under permissive licences.** Deliberate lying
   down on a bed or sofa (the UR Fall false alarms) exists in GMDCSA-24 only as
   15 short segments. Lying-down, kneeling and floor-exercise clips from the
   deployment rooms would help most; public sets with them (UR Fall ADL, Le2i,
   OmniFall, UB-SuitFall) are non-commercial.
2. **Skeleton-only input at ~3 Hz loses the fall itself**; 10 Hz helped the
   ranking only a little, so pose alone looks insufficient. A person-box
   aspect/height signal from the detector (runs every frame) or a small video
   model on the person crop would add information the skeleton lacks; neither
   is in the replay data yet.
3. **Test size**: with 40 non-fall test clips the 2% cap means zero false
   clips; a larger sealed negative set (hours of normal activity) is needed to
   measure a false-alarm rate that low.

## Reproduce

```text
# data (see training/ingest_fall_sources.py for sources and licences)
git clone --depth 1 https://github.com/ShreeyaTapaswi/Fall-Detection-Dataset datasets/external/shreeya-fall
# UR Fall: fall-NN-cam0.mp4 / adl-NN-cam0.mp4 and urfall-cam0-falls.csv from https://fenix.ur.edu.pl/mkepski/ds/uf.html
#   into datasets/external/urfall/, then RGB half: ffmpeg -i X -vf crop=iw/2:ih:iw/2:0 rgb/X
python -m training.ingest_fall_sources shreeya
python -m training.ingest_fall_sources urfall
python -m training.extract_clip_poses --manifest behavior-dataset/manifests/shreeya.jsonl \
  --manifest behavior-dataset/manifests/urfall.jsonl --out datasets/prepared/pose-actions/poses-3hz --fps 3 --workers 4
python -m training.fall_sealed_splits
python -m training.estimate_fall_onset
# validation replay (never the test while developing)
python -m training.prepare_action_replay --manifest behavior-dataset/manifests-sealed/{sphar,gmdcsa24,caucafall,running-posture,shreeya}.jsonl \
  --poses datasets/prepared/pose-actions/poses-3hz --out work/sealed/val-replay.jsonl --splits val
node --experimental-strip-types scripts/evaluate-action-runtime.mjs --input work/sealed/val-replay.jsonl \
  --model public/models/action-shadow/model.json --out work/sealed/val-replay-out.json
node scripts/fall-sealed-metrics.mjs work/sealed/val-replay-out.json val --clips
# sealed test (shreeya + urfall manifests, --splits test), shipped runtime as baseline
node --experimental-strip-types scripts/evaluate-action-runtime.mjs --input work/sealed/test-replay.jsonl \
  --model public/models/action-shadow/model.json --baseline-model public/models/action-shadow/model.json \
  --baseline-module <dir with ba9fcdb lib/ai/action-*.ts>/action-shadow.ts --out test-runtime-replay.json
node --experimental-strip-types scripts/fall-event-timing.mjs work/sealed/test-replay.jsonl \
  public/models/action-shadow/model.json test behavior-dataset/manifests-sealed/urfall.jsonl
```

Validation experiments: `training/experiments/fall_sealed_20261125/` (run from
the repo root). Input hashes: validation replay `5c034e97…a44795`, test replay
`c1ea088e…dd29c`, model `e64e85fa…05e078`. Files in
`reports/fall-sealed-20261125/`: validation metrics (shipped, candidate),
calibration grid, sealed test replay and summary, timing.

## Next step tried: detector person-box features (validation only, 2026-11-25 later)

The dashboard's COCO detector (YOLO26s, `public/models/coco/model.onnx`) runs
every frame cycle and keeps a person box when MediaPipe loses the skeleton. Its
boxes were extracted at the 3 Hz pose times with the dashboard's preprocessing
(`training/extract_person_boxes.py`, train/val only; the opened test clips were
not used again) and turned into 14 features per track: box aspect now / min /
change, height and width relative to the tallest box in the last 6 s, top /
bottom / centre drop within 1.5 s and its speed, box coverage
(`training/experiments/fall_sealed_20261125/box_exp.py`). Gradient boosting,
binary fall vs not, own track, lie-down windows x5; clip score = best window
(no runtime confirmation yet, so this is a ranking proxy, not the exact runtime).

| Validation, 73 falls / 325 non-fall clips | Clip AUROC | Falls at <= 2% false clips |
|---|---:|---:|
| Skeleton features only (same setup) | 0.930 | 35/73 |
| Box features only | 0.920 | 51/73 |
| **Skeleton + box features** (3 cadence draws + mirror) | **0.941** | **54/73** |
| Same, two consecutive windows required | 0.880 | 52/73 |

Best per source: GMDCSA-24 32/36 (5/42 false), CAUCAFall 13/20 (1/20 false:
kneel), Shreeya 9/17, SPHAR 0/250 false. Box features help most where the
skeleton fails; the remaining false alarms are deliberate lying down, floor
exercise and kneeling. This is the best validation ranking so far (54/73 vs
48/73 for the shipped model) but still far from 90%; it is not ported to the
runtime and has no clean test yet. Logs:
`fall-sealed-20261125/box-experiment-validation*.txt`.

## Follow-up

The skeleton + box idea became a locked candidate and was tested once on a new
clean public set: `reports/fall-box-20261126.md` (UB-SuitFall: 59/60 falls,
55/60 within 3 s, 6/48 false alarms, all deliberate lying down).

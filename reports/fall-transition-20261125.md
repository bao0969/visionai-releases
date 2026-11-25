# Fall recall: rapid-transition check and lie-down-weighted retrain — 2026-11-25

Owner asked (Claude, Codex unreachable from this cloud session) to move the
fall/running trial further from a demo. Running is unchanged. Falling catches
more falls with the same number of false clips on the fixed replay. It is still
a screen-only trial with no automatic alert, and it has **not** been measured on
the owner's UGREEN webcam or the office Imou camera.

## What limited fall recall

All data was re-fetched in this session from the publishers (CAUCAFall and
Running Posture Analysis from Mendeley with every publisher SHA-256 checked,
SPHAR and GMDCSA-24 from GitHub) and skeletons re-extracted at 3 Hz. The shipped
`aa4d9f1e…` model scored exactly the recorded numbers on the rebuilt replay
(validation fall 16/31, false 1/91; test 9/23, false 2/81), so the rebuild is a
faithful baseline even though MediaPipe output differs slightly between machines.

On validation, 13 of the 15 missed falls had a classifier score of at least
0.98 that the hand-written motion rule then rejected. The rule wanted the hips to
drop 0.35 torso lengths **and** the torso to end tilted or the hips near visible
ankles **and** a 1 torso/s downward interval. Falls backwards off a chair keep
the hips at seat height while the torso rotates; falls towards the camera keep
the torso vertical in the image. Neither passes. Removing the rule entirely
caught 25/31 but lets a person who is already lying be flagged, so it was not
an option.

## Changes

1. `lib/ai/action-motion.ts`: the fall transition also passes when, within 1 s,
   the torso rotates at least 40° towards horizontal or the hips drop at least
   30% of the visible body size. The old rule still counts. Lying still or lying
   down slowly (2-4 s) never shows it. Quick bending or sitting does, so
   rejecting those is now the trained classifier's job; the unit test states
   this contract. Parameters were picked from validation distributions;
   30°/50° and 0.25/0.4 gave the same validation result (22-23/31, 0-1 false).
2. `training/train_pose_action.py --lying-weight 5`: non-fall windows inside
   GMDCSA-24 "sleeping" segments (a person deliberately lying down) weigh 5x in
   training. `--label-after-fall` (windows after the fall span as normal) was
   also added and tried; it did not help on validation and is not used.
3. Thresholds from the existing runtime calibrator on validation only (maximum
   recall under a 2% false-clip cap, ties to the lower threshold): fall
   **0.95** (was 0.85), running 0.8 (unchanged).

## Results (exact TypeScript runtime replay)

| Split | Fall caught | False fall clips | Running caught | False running |
|---|---:|---:|---:|---:|
| Validation, before | 16/31 | 1/91 | 6/7 | 0/115 |
| **Validation, after** | **23/31** | **1/91** | 6/7 | 0/115 |
| Test, before | 9/23 | 2/81 | 6/7 | 0/97 |
| **Test, after** | **13/23** | **2/81** | 6/7 | 0/97 |
| Benchmark-only, after | 0/1 | 0/337 | 59/61 | 0/277 |

Test gains: GMDCSA-24 subject 4 falls 05, 12, 17; CAUCAFall subject 4 backwards
and forwards, subject 8 fall-while-sitting. Test losses: GMDCSA-24 falls 04 and
07 (now below 0.95). Test false clips: before "walking; exercising" and
"exercising"; after "exercising" and "walking; sleeping". **Lying down on a bed
remains the main confusion.** 83 unscorable test clips are excluded, not counted
as correct. Benchmark-only falls are almost all unscorable (CASIA, tiny people).

## How the test split was used — read before quoting numbers

The test split was opened twice. The first candidate (shipped weights, new
rule, threshold 0.95) gave 13/23 with **4/81** false clips, three of them people
lying down on a bed. The lie-down weighting was then chosen from that
observation, selected on validation (where it tied the first candidate at 23/31,
1/91), and replayed on test once more. The final test row is therefore **not a
blind holdout**; it is development evidence on reused clips, like the previous
revisions. Only the numeric thresholds are validation-only.

## Limits

- No owner-camera measurement. The UGREEN webcam observation that recognition is
  good there is still unmeasured; a short labelled recording (falls onto a mat,
  lying on a sofa, sitting, bending, walking) is the next real test.
- 10/23 test falls are still missed; most have no usable skeleton during the
  fall or the person leaves the frame.
- Staged single-room falls; elderly or occluded falls are not represented.
- No alert route, Telegram or `BehaviorKind` is added.

## Reproduce

Data fetch: CAUCAFall v4 (`7w7fccy7ky`, `.avi` and per-frame `.txt` only) and
Running Posture Analysis v1 (`9cr3fjhrzy`) through the Mendeley public API with
publisher SHA-256 checks; SPHAR and GMDCSA-24 as in `docs/pose-action-training.md`.
Then `ingest_*`, `extract_clip_poses --fps 3` into
`datasets/prepared/pose-actions/poses-3hz`, and:

```text
python -m training.train_pose_action \
  --manifest behavior-dataset/manifests/sphar.jsonl \
  --manifest behavior-dataset/manifests/gmdcsa24.jsonl \
  --manifest behavior-dataset/manifests/caucafall.jsonl \
  --manifest behavior-dataset/manifests/running-posture.jsonl \
  --poses datasets/prepared/pose-actions/poses-3hz \
  --out reports/fall-transition-20261125 \
  --checkpoint training/checkpoints/fall_running_20261125.pkl \
  --cadence browser --draws 2 --targets falling,running \
  --max-false-positive-rate 0.02 --skip-oof --collapse-normal --models logreg \
  --lying-weight 5 --export reports/fall-transition-20261125/candidate-model.json \
  --fixture tests/fixtures/action-shadow-parity.json
python -m training.prepare_action_replay (same four manifests) \
  --poses datasets/prepared/pose-actions/poses-3hz --out work/pose-replay.jsonl
node --experimental-strip-types scripts/evaluate-action-runtime.mjs \
  --input work/pose-replay.jsonl --model reports/fall-transition-20261125/candidate-model.json \
  --out reports/fall-transition-20261125/runtime-calibration.json --calibrate --max-fpr 0.02 --tie lowest
```

Copy the chosen thresholds into the exported JSON as
`public/models/action-shadow/model.json` (23,614 bytes, SHA-256
`e64e85fabab77b5280f05c9d9c6bd108bcdd0d73a0d902f79b58e3b75905e078`) and replay
without `--calibrate`, with `--baseline-model` (the 2026-11-01 model) and
`--baseline-module` (its `action-*.ts` from `e677b7d`). Receipt:
`fall-transition-20261125/verification.json`.

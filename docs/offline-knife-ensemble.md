# Offline knife detection

After three public-data training attempts failed to improve knife-v2, Codex
and Claude tested complementary inference with the already shipped COCO YOLO26s.
The offline profile is `training/knife_ensemble_profile.json`. It retains every
knife-v2 box above **0.20**, adding only COCO knife boxes above VAL-locked **0.90**.
Only contiguous COCO class **43** is exposed, alongside xywh; phone class 67 and
person scores cannot become knife detections. This ensemble is not a new model
training run. It needs no additional downloaded weights.

## Run on a downloaded image

From the repository root with the pinned Python dependencies installed:

```powershell
python -m training.detect_knife_ensemble --image 'C:/path/to/knife-photo.jpg' --profile training/knife_ensemble_profile.json --out 'C:/path/to/detections.json' --preview 'C:/path/to/preview.png'
```

Input is a local image. JSON records boxes, source scores, thresholds, model
hashes and profile hash. Coordinates use the resized image, maximum width 960,
also used for the preview. Blue boxes are retained knife-v2 candidates; orange
boxes are additional COCO candidates. Scores are not calibrated probabilities.
A rectangle may still be wrong. The actual selected public example finds both
knives in orange and retains a false blue box on a pistol magazine.

There is no camera connection, live alert, person association, holding-action
classification or automatic deployment. The profile is offline research and
does not satisfy the unchanged legacy standalone promotion gate. Camera accuracy
is unverified. Public TEST qualification does not certify every new image.
Unqualified development profiles require explicit `--research`.

## Reproduce evaluation

Prepare the native ancestry-aware evaluation bundle using
`public-knife-training.md`, then use separate artifact paths outside Git:

```powershell
python -m training.evaluate_knife_ensemble --dataset 'C:/path/to/bundle' --split val --out 'C:/path/to/val.json' --cache 'C:/path/to/val-predictions.json' --workers 2
python -m training.evaluate_knife_ensemble --dataset 'C:/path/to/bundle' --split test --val-report 'C:/path/to/val.json' --out 'C:/path/to/test.json' --cache 'C:/path/to/test-predictions.json' --workers 2
```

TEST requires a qualifying VAL report with unchanged models/evaluator and uses
its locked threshold without a sweep. Cache reuse checks dataset/model/code
hashes and actual image/label fingerprints. Changed or unreadable holdouts fail.
Auxiliary duplicates are removed against baseline; a larger uncalibrated score
from another model cannot suppress a baseline detection.

The research criterion was defined before full VAL/TEST: strict aggregate recall
improvement, no reduction in any represented source/size or total box recall,
and TEST false-knife rate within one percentage point of baseline. Per-slice
non-regression suits an augmentation that preserves baseline evidence. The
unchanged standalone gate is reported separately; it still says `NOT_BETTER`
because lab recall did not strictly improve. Neither verdict deploys anything.

Public TEST: found **287 -> 298/690 (41.6% -> 43.2%)**; negative images with a
false knife **25 -> 26/472 (5.3% -> 5.5%)**. This is a modest gain, not verified
CCTV/commercial accuracy. Full results: `../reports/knife-ensemble-results-20261013.md`.

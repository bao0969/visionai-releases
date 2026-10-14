# Public-image knife research with overlapping crops

The measured 2026-10-14 profiles are **NOT_QUALIFIED**: new COCO TEST found
4 -> 63/117 positive images but negative-image alarms increased 23 -> 42/400.
The fixed two-call arm found 60 with 37 alarms. Both fail the false-rate budget.
See `../reports/knife-sliced-results-20261014.md`; no production promotion.

`training/knife_sliced_inference.py` preserves full-frame knife-v2 detections at
0.20 and adds the shipped COCO YOLO26s **knife class 43** at 0.20. Four corner
crops, each 60% of frame width and height, enlarge objects without reading labels
or relying on person/hand detection. Crop detections are translated back to frame
coordinates, deduplicated and added without replacing full-frame evidence.

This explores the general sliced-inference approach described by
[SAHI](https://github.com/obss/sahi), through the existing production-parity
ONNX decoder. It does not install SAHI, copy its implementation or claim an
equivalent SAHI benchmark. It uses existing weights, not another training run.

The previous offline ensemble required the exact baseline negative-image alarm
count and selected COCO 0.90. This experiment explicitly changes **VAL selection**
to the previously documented research tolerance: up to **one percentage point**
more negative images with false knives than knife-v2 alone. It may choose a tile
threshold 0.20..0.90, or disable tiles entirely if they add no useful detections.
The maximum allowed VAL count uses integer arithmetic, not rounded percentages.
The original standalone promotion gate remains separately reported; no threshold,
weight, live alert or dashboard model is changed.

## Measure on development data

Use the ancestry-aware evaluation bundle in `public-knife-training.md`. Reports,
prediction caches and all media belong outside Git:

```powershell
python -m training.evaluate_knife_sliced --dataset 'C:/data/development-bundle' --split val --full-frame-cache 'C:/reports/ensemble-full-val-predictions.json' --cache 'C:/reports/sliced-val-predictions.json' --out 'C:/reports/sliced-val.json' --workers 2
```

`--full-frame-cache` is optional. Reuse verifies its model/parity/dataset hashes,
COCO class selector, actual image/label hashes, sample order and truth coordinates.
The older full-frame evaluator hash is preserved in that cache and its file hash
is recorded in the new report. This reuses inference, not earlier thresholds or
verdicts. Without the option both full-frame models are run again.

## New public holdout

The old knife TEST was already used for the conservative ensemble. This evaluator
requires a **new** TEST corpus whose protected sample list is bound to the exact
development report. The public-only builder selects every remaining COCO val2017
knife image and a seeded sample of knife-free confuser images, before predictions.
It excludes old source-image groups, SHA copies, <=2-bit dHash copies and original
parents of derived training crops. Knife crowd annotations are excluded; invalid
geometry fails rather than being silently relabeled. Source images/annotations
must already be downloaded from [official COCO](https://cocodataset.org/#download).
Metadata retains original image license IDs and the COCO license table.

```powershell
python -m training.prepare_knife_fresh_coco_test --annotations 'C:/data/instances_val2017.json' --images 'C:/data/coco-val2017' --development 'C:/data/development-bundle' --output 'C:/data/fresh-coco-test'
python -m training.evaluate_knife_sliced --dataset 'C:/data/fresh-coco-test' --split test --val-report 'C:/reports/sliced-val.json' --cache 'C:/reports/sliced-test-predictions.json' --out 'C:/reports/sliced-test.json' --workers 4
```

TEST uses the VAL-locked thresholds without a sweep. The research check requires
strict aggregate positive-image recall improvement, no reduction in any represented
source/size or total box recall, and negative-image false rate within one point
of baseline. This evaluates object boxes with IoU >=0.5; a false box elsewhere on
a positive image never counts as finding its knife. Box precision is also reported
because negative-image alarm rate excludes false boxes on positive images.

COCO-only TEST lacks lab/weapon-video coverage. The broader legacy gate can return
`DATA_GAP`; a successful research result does not satisfy that broader requirement.
Generic model selection and previous non-knife studies may have used COCO val2017;
this is not claimed independent of every pretrained model decision or CCTV data.
No prior holdout labels are changed in response to predictions. Extracting more
frames from an existing VAL/TEST video for TRAIN would leak its recording and is
not an acceptable fix; new training recordings must be distinct.

## Run a local image

```powershell
python -m training.detect_knife_sliced --image 'C:/data/photo.jpg' --profile 'C:/reports/sliced-test.json' --out 'C:/reports/photo-detections.json' --preview 'C:/reports/photo-preview.png'
```

An unqualified or VAL-only profile needs explicit `--research`. The image CLI
checks model hashes, inference code/decoder hashes, recipe and thresholds before
loading models. Blue is retained knife-v2; orange is full-frame COCO; magenta is
additional tile evidence. Coordinates refer to the resized frame, maximum width
960. Scores are model scores, not calibrated probabilities.

Images run offline, with alerts disabled. CPU inference time is measured for the
actual image; it does not predict browser/WebGPU throughput. At most six model
calls are needed (two full frames, four COCO crops); with tiles disabled only two
are run. There is no camera connection or action/holding classification here.

Use either committed review profile with explicit research mode:

```powershell
python -m training.detect_knife_sliced --image 'C:/data/photo.jpg' --profile training/knife_sliced_profile.json --research --out 'C:/reports/review.json'
python -m training.detect_knife_sliced --image 'C:/data/photo.jpg' --profile training/knife_fullframe_review_profile.json --research --out 'C:/reports/fast-review.json'
```

Runtime source fingerprints normalize CRLF to LF so equivalent Windows/Linux
checkouts work; model, media, labels and report hashes remain exact byte hashes.
Saved measured profiles retain the actual historical evaluator hash. Subsequent
guard improvements do not alter numerical scoring; fresh reproduction requires
new VAL/cache/report paths under the current evaluator, not editing old caches.

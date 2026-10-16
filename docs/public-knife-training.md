# Public knife training without camera capture

The owner resumed this scoped work on 2026-10-12 and asked Codex and Claude
Code to train from public internet/Git datasets. No new Imou recording, private
camera image, synthetic blade or model-generated label is used by this pipeline.
Training and ONNX export do not publish a model or change dashboard thresholds.

The input is the previously downloaded public knife-v3 corpus, prepared by
`training/prepare_knife_v3_dataset.py`: OD-WeaponDetection/Sohas, Open Images,
and COCO. The bounded sampler excludes the synthetic source. It preserves
original split decisions, excludes training near-copies within two dHash bits
of **every** original validation/test image, balances positive/negative examples,
and limits repeated frames from each source recording. Source license metadata
is retained; images keep their publisher's terms, not the code repository's
license. Do not treat dataset size or README accuracy as evidence of performance.

## Reproduce the clean experiment

Install the pinned training dependencies in an isolated Python environment
using `requirements-dev.txt` and the PyTorch CPU wheel index if using CPU.
The actual workstation run used Ultralytics 8.4.131 and torch 2.13.0+cpu.
Use separate directories for every attempt; scripts refuse to overwrite one.
Examples below use PowerShell and assume the public corpus and trusted original
single-class knife-v2 checkpoint have already been downloaded:

```powershell
$dataRoot = 'C:/Users/DP-IT/Downloads/du-an-data'
$runRoot = 'C:/Users/DP-IT/Documents/ChatGPT/New project 3/reports/knife-public-training-20261012'
$corpus = "$dataRoot/datasets/yolo-knife-v3"

python -m training.prepare_knife_public_pilot --source $corpus --out "$runRoot/clean-context-source" --max-train-per-group 16
python -m training.degrade_knife_public_pilot --source "$runRoot/clean-context-source" --out "$runRoot/clean-context-data" --protected-manifest "$corpus/split_manifest.json"
python -m training.train_public_knife_pilot --dataset "$runRoot/clean-context-data" --out "$runRoot/v2-clean-context" --checkpoint "$dataRoot/knife-v3/knife-v2/best.pt" --epochs 8 --threads 4 --learning-rate 0.0003
python -m training.export_knife_onnx --checkpoint "$runRoot/v2-clean-context/fit/weights/best.pt" --output "$runRoot/v2-clean-context/candidate.onnx" --threshold 0.20 --manifest-out "$runRoot/v2-clean-context/candidate-manifest.json"
```

The training recipe freezes the first ten model modules, uses AdamW, 512 px
inputs, batch four and no RAM cache. `progress.json` records completed epochs;
`fit/results.csv` and `fit/weights/` contain real metrics/checkpoints. With no
`--checkpoint`, the runner downloads official Ultralytics YOLO11n and trains a
separate baseline experiment. Downloaded Torch checkpoints are executable model
inputs: accept only trusted weights; a random GitHub `.pt` is not equivalent.

### Local GPU experiment

The frozen-backbone default learning rate remains 0.001; fine-tuning all layers
(`--freeze 0`) now defaults to **0.0001**, on CPU or GPU. An explicit
`--learning-rate` overrides either default. New runs use `degrees=0`: the
2026-10-15 probes found that 0.001 damaged the YOLO11s initialization when all
layers were unfrozen, while 30-degree rotation loosened thin knife boxes.
On a CUDA workstation,
`--device 0 --batch-size 4 --freeze 0 --base-model yolo11s` selects the first
local GPU and fine-tunes every layer of the official larger initialization.
The runner refuses an unavailable GPU and records the actual Torch/Ultralytics
versions, GPU name and initial checkpoint SHA. These options change the
experiment, not production; keep a separate output directory and compare the
exported candidate on validation. The run remains bounded to at most 20 epochs.

```powershell
python -m training.train_public_knife_pilot --dataset 'C:/data/audited-public-pilot' --out 'C:/reports/knife-yolo11s-gpu' --device 0 --batch-size 4 --freeze 0 --base-model yolo11s --epochs 20 --threads 4 --workers 2 --learning-rate 0.0001
```

`--workers` requests 0..8 data loader processes (default 0).
Start with 2 on Windows and reduce it if memory is tight; `--threads` separately
controls Torch CPU threads. The worker count can also be changed on resume.
Ultralytics currently forces data loader workers to zero for CPU training;
the requested worker count recorded in `progress.json` mainly controls GPU runs.
Coordinate GPU ownership in `../COLLAB-CLAUDE-CODEX.md` before a training run.
Ultralytics may repair corrupt JPEGs in place during dataset scanning: train
from a separate working copy and verify protected image hashes afterward.

Resume must repeat the original device, batch, freeze, epoch and learning-rate
options with `--resume`; saved optimizer/dataset settings are checked. In
particular, resuming an old `--freeze 0` run at 0.001 requires explicitly
passing `--learning-rate 0.001`. Resume retains the checkpoint's augmentation
settings (including its original rotation); use a new output directory for the
corrected recipe. A new
corpus reconstructed from upstream is not yesterday's exact dataset, and it
does not establish the shipped knife-v2 checkpoint's training ancestry. Do not
claim an ancestry-cleared baseline comparison without that original manifest.

If training is interrupted, resume its own saved optimizer/checkpoint rather
than silently restarting from the base model:

```powershell
python -m training.train_public_knife_pilot --dataset "$runRoot/clean-context-data" --out "$runRoot/v2-clean-context" --epochs 8 --threads 4 --learning-rate 0.0003 --resume
```

Resume requires this run's `fit/weights/last.pt`, verifies dataset image bytes
against the audit and checks saved dataset, epoch target, learning rate and
output directory. Do not pass a different `--checkpoint`. An interrupted epoch
is repeated; previously completed metrics remain in `fit/results.csv`.
Ultralytics resumes optimizer/training state, but bit-for-bit equivalence with
an uninterrupted run is not asserted. `progress.json` records the resume
checkpoint SHA and completed epoch; timing excludes downtime between sessions.

Context crops, resolution reduction, blur and JPEG compression are generated
on **training only**, with the same augmentation probability for positives and
negatives. If a crop leaves an ambiguous annotated knife sliver, it falls back
to the original frame and preserves labels. Dropping a surviving knife label
could otherwise teach the model that a knife is background. Fully excluded
objects have no pixels in the crop. Derived images are not new independent data.
The independently inspected fork annotation is explicitly quarantined only
from training; this never removes a difficult validation/test result.

## Compare before promoting

Build an evaluation bundle with native original holdouts, actual transformed
training provenance **and** the warm-start checkpoint's original training
manifest. Merely checking the old dataset's training records misses derivatives;
merely checking the pilot misses what its pretrained base already learned.

Missing dHashes in legacy ancestry cannot be silently skipped. The bundle
computes them from original SHA-verified image bytes and records coverage;
unavailable originals block preparation. For this run, 305 missing values were
filled, including 26 old Open Images files recovered from the publisher into
the separate recovery tree, with original SHA-256 verification.

```powershell
python -m training.prepare_knife_evaluation_bundle --source $corpus --trained-data "$runRoot/clean-context-data" --out "$runRoot/clean-context-evaluation-with-ancestry" --base-training-manifest "$dataRoot/knife-v3/split_manifest.json"
python -m training.evaluate_knife_candidates --dataset "$runRoot/clean-context-evaluation-with-ancestry" --split val --model knife-v2=public/models/knife/model.onnx --model "candidate=$runRoot/v2-clean-context/candidate.onnx" --baseline knife-v2 --candidate candidate --workers 1 --out "$runRoot/clean-full-val.json"
```

The evaluator reproduces the dashboard's preprocessing and NMS, and selects the
candidate threshold on VAL to match the production baseline's false-knife rate.
The original public VAL has no positive `lab` slice; the existing promotion gate
therefore returns `DATA_GAP`. Do not claim that gate passed. A full TEST comparison
must use thresholds fixed on validation, once, with no test-based adjustment.
Aggregate recall cannot hide regression on video-style knives or false alerts
on phones/forks/scissors. Public holdouts do not establish Imou performance.

Source images must match the original manifest's SHA-256. On this workstation,
one old VAL image (`kd-a04128779ce58f9c.jpg`, upstream `knife_71.jpg`) had changed
bytes. It was downloaded again from the publisher, matching the protected hash
exactly, into a separate recovery directory. The original corpus was unchanged.
For that existing corpus, append `--recovered-images "$runRoot/exact-hash-recovery"`
to the bundle command. Replacements must mirror original relative paths and
match original SHA-256 exactly; approximate substitutes and silently updated
holdout hashes are rejected. The bundle records recoveries explicitly.

Keep media, datasets, weights and run logs outside Git. Commit only reproducible
code, tests and sanitized outcome reports. The shipped model stays knife-v2
unless an eligible candidate actually passes the comparison and runtime gates.

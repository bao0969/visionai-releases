# LocateAnything teacher pipeline

## Decision

VisionAI must **not** replace its realtime ONNX path with LocateAnything-3B.
The 3B model is integrated only as an offline research/teacher model that can
propose boxes for new training data. Production inference remains the existing
small ONNX models plus the decision engine.

This split is intentional:

- the current workstation uses a GTX 1650 and Windows;
- NVIDIA documents Linux and Ampere/Lovelace/Hopper/Blackwell as the supported
  deployment targets for LocateAnything-3B;
- the released weights are licensed for non-commercial research use;
- VisionAI needs realtime camera inference, while teacher inference can run
  asynchronously on a stronger Linux GPU or temporary cloud GPU.

## Non-negotiable data rule

LocateAnything output is **never ground truth**. `locateanything_teacher.py`
writes `not_ground_truth: true`, `review_required: true`, and does not create a
`ground_truth` field.

Do not expose teacher proposals to the reviewer who labels the locked golden
final-test set. That evaluator is meant to measure the production system against
independent human labels. Teacher-assisted labels belong to training/development
data only.

## What it proposes

The default `visionai` preset runs separate phrase-grounding queries for:

- person
- cell phone
- knife
- sitting person
- standing person
- person actively using/looking at a phone
- person holding a knife

Queries are intentionally separate so every returned box has an unambiguous
VisionAI label. The model does not provide a calibrated confidence in its text
box output, so the adapter stores `confidence: null` rather than inventing one.

## Recommended workflow

1. Ingest footage normally with `training/ingest_cctv.py`.
2. Keep golden evaluation annotation independent with `training/annotate_cctv.py`.
3. On a separate training/development copy, run the teacher to generate proposal
   boxes.
4. Human-review the proposed boxes before using them for training.
5. Train/distill a small detector/classifier suitable for the production GPU.
6. Export the accepted small model to ONNX and benchmark it on the untouched
   golden set before promotion.

## Dry run on the current workstation

A dry run validates the candidate manifest and prompt plan without importing
PyTorch, downloading the model, or doing inference:

```bash
python training/locateanything_teacher.py \
  --candidates datasets/golden-cctv/candidates.jsonl \
  --out datasets/teacher-proposals/visionai.jsonl \
  --preset visionai \
  --limit 20 \
  --dry-run
```

## Real inference on a supported Linux GPU host

Install PyTorch for the host CUDA version first, then:

```bash
pip install -r training/requirements-locateanything.txt

python training/locateanything_teacher.py \
  --candidates datasets/golden-cctv/candidates.jsonl \
  --out datasets/teacher-proposals/visionai.jsonl \
  --preset visionai \
  --device cuda \
  --dtype bfloat16 \
  --generation-mode hybrid \
  --resume
```

The script refuses Windows, CPU-only, and pre-Ampere CUDA targets by default.
`--allow-unsupported-hardware` exists only for deliberate experiments and does
not make unsupported hardware production-safe.

## Custom objects

Open-vocabulary labels can be added without changing code:

```bash
python training/locateanything_teacher.py \
  --candidates datasets/golden-cctv/candidates.jsonl \
  --out datasets/teacher-proposals/custom.jsonl \
  --query "helmet=person wearing a safety helmet" \
  --query "smoke=visible smoke" \
  --device cuda
```

## Promotion gate

A teacher-assisted model should enter production only after all of the following
are true:

- proposals were human reviewed;
- training and golden/evaluation media are content-hash separated;
- final-test labels were created independently of the teacher;
- the exported ONNX artifact passes the existing model/manifest checks;
- replay and golden-set metrics meet the project acceptance thresholds;
- latency/memory are measured on the actual VisionAI deployment hardware;
- model/data licenses allow the intended deployment.

Until those gates pass, LocateAnything remains an R&D data tool, not a
production dependency.

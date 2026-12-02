# Recheck knife metrics from saved predictions

`training/knife_prediction_evidence.py` records decoded predictions after NMS,
then independently matches them to ground truth without importing ONNX Runtime,
PyTorch, a camera, or the evaluator that produced the predictions. It does not
train models, choose thresholds, or authorize a deployment.

Each document has schema `knife-prediction-evidence-v1`, the frozen plan, model
and dataset-manifest SHA-256 values, class index 0, one class, the score floor,
the exact record count, and a list of records. Each record contains:

- `image_id` and the recording/source `group`;
- `image_sha256` and `label_sha256`;
- `width` and `height` of the coordinate frame used for scoring;
- `truth`, a list of `[x1, y1, x2, y2]` ground-truth boxes;
- `predictions`, a list of `{ "box": [x1, y1, x2, y2], "score": 0.8 }` objects.

Empty predictions must be an explicit empty list. Missing predictions, repeated
image IDs or image SHA-256 values, incomplete documents, non-finite values,
invalid/invisible boxes, scores outside the declared range, and changed payloads
are errors. The duplicate check covers the entire document across source groups.
Ground-truth boxes crossing an image boundary retain their original coordinates
when they still intersect the frame; the reader does not silently clip labels.

```python
from pathlib import Path
from training.knife_prediction_evidence import (
    compare_evidence, load_evidence, score_evidence, write_evidence,
)

checksum = write_evidence(Path("candidate.json"), document)
verified = load_evidence(
    Path("candidate.json"), expected_sha256=checksum,
    plan_sha256=frozen_plan_sha,
    model_sha256=frozen_model_sha,
    manifest_sha256=frozen_manifest_sha,
)
metrics = score_evidence(verified, threshold=0.35)
comparison = compare_evidence(baseline_document, verified, threshold=0.35)
```

Writing uses exclusive creation. Existing or partially written evidence is kept
and cannot be silently replaced. Reading hashes and parses the same bytes and
rejects repeated JSON field names.
Scoring below the recorded score floor is rejected. Matching is greedy by
descending score, one prediction per ground-truth box, at IoU >= 0.5 by default.
An image is found only when at least one ground-truth box matches. False-image
counts include negative images with one or more retained predictions.

Pair comparisons require identical complete image/label/group/coordinate/GT
identities and the same plan and manifest; they never take an intersection of
two datasets to improve the score. Comparisons are explicitly marked
`EXPLORATORY_REPLAY_NO_PROMOTION` with `promotion_qualified: false`.

The caller remains responsible for verifying the manifest's actual membership,
image/label bytes and source provenance before inference, and for checking the
inference code, model bytes, runtime and preprocessing against the frozen plan.
This module cannot certify input provenance from caller-supplied hash strings.
It does not make reused validation independent, establish camera performance,
or permit reopening the consumed knife TEST v4. Original protocol receipts and
their research conclusions must remain unchanged.

Run the regression suite with:

```powershell
python -m unittest discover -s tests -p test_knife_prediction_evidence.py -v
```

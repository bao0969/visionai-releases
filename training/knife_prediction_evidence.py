"""Portable, strict knife-prediction evidence and independent IoU rematching.

No inference, training, threshold selection or deployment happens in this module.
The caller must pin provenance before inference and provide predictions decoded
into the saved frame coordinates. Empty predictions are explicit observations;
missing, malformed or changed records are errors, never negative detections.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from sys import float_info

SCHEMA = "knife-prediction-evidence-v1"


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _hash(value):
    if not isinstance(value, str) or len(value) != 64 or any(c not in "0123456789abcdef" for c in value):
        raise ValueError("invalid SHA-256")


def _number(value):
    if (isinstance(value, bool) or not isinstance(value, (float, int))
            or not -float_info.max <= value <= float_info.max):
        raise ValueError("non-numeric or out-of-range evidence")
    return value


def _box(box, width, height):
    if not isinstance(box, list) or len(box) != 4:
        raise ValueError("invalid box")
    x1, y1, x2, y2 = map(_number, box)
    # Human YOLO boxes may slightly exceed the visible frame. Require a visible
    # intersection while retaining exact coordinates used by the frozen scorer.
    if not (x1 < x2 and y1 < y2 and x2 > 0 and y2 > 0 and x1 < width and y1 < height):
        raise ValueError("empty or invisible box")


def validate(document):
    if not isinstance(document, dict) or document.get("schema") != SCHEMA:
        raise ValueError("unsupported evidence schema")
    for key in ("plan_sha256", "model_sha256", "manifest_sha256"):
        _hash(document.get(key))
    if type(document.get("class_index")) is not int or type(document.get("num_classes")) is not int or document["class_index"] != 0 or document["num_classes"] != 1:
        raise ValueError("expected one-class knife predictions")
    floor = _number(document.get("score_floor"))
    if not 0 < floor < 1:
        raise ValueError("invalid prediction floor")
    rows = document.get("records")
    if not isinstance(rows, list) or not rows or type(document.get("record_count")) is not int or document["record_count"] != len(rows):
        raise ValueError("missing or incomplete evidence")
    seen_ids = set()
    seen_image_hashes = set()
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("invalid record")
        identifier = row.get("image_id")
        if not isinstance(identifier, str) or not identifier or identifier in seen_ids:
            raise ValueError("missing or duplicate image identity")
        seen_ids.add(identifier)
        if not isinstance(row.get("group"), str) or not row["group"]:
            raise ValueError("missing source group")
        image_hash = row.get("image_sha256")
        _hash(image_hash)
        if image_hash in seen_image_hashes:
            raise ValueError("duplicate image SHA-256 in evidence")
        seen_image_hashes.add(image_hash)
        _hash(row.get("label_sha256"))
        width, height = _number(row.get("width")), _number(row.get("height"))
        if width <= 0 or height <= 0:
            raise ValueError("invalid frame dimensions")
        truth, predictions = row.get("truth"), row.get("predictions")
        if not isinstance(truth, list) or not isinstance(predictions, list):
            raise ValueError("missing ground truth or predictions")
        for box in truth:
            _box(box, width, height)
        for prediction in predictions:
            if not isinstance(prediction, dict):
                raise ValueError("invalid prediction")
            _box(prediction.get("box"), width, height)
            score = _number(prediction.get("score"))
            if not floor <= score <= 1:
                raise ValueError("prediction outside declared score range")
    return document


def write_evidence(path: Path, document) -> str:
    """Create once. Existing evidence, including failed/truncated writes, is kept."""
    validate(document)
    data = (json.dumps(document, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n").encode()
    with Path(path).open("xb") as output:
        output.write(data)
    return digest(data)


def _unique_object(pairs):
    document = {}
    for key, value in pairs:
        if key in document:
            raise ValueError(f"duplicate evidence field: {key}")
        document[key] = value
    return document


def load_evidence(path: Path, *, expected_sha256: str, plan_sha256: str,
                  model_sha256: str, manifest_sha256: str):
    """Hash and parse the same bytes. Caller expectations are mandatory."""
    _hash(expected_sha256)
    data = Path(path).read_bytes()
    if digest(data) != expected_sha256:
        raise ValueError("evidence bytes changed")
    document = validate(json.loads(data, object_pairs_hook=_unique_object))
    for key, expected in (("plan_sha256", plan_sha256), ("model_sha256", model_sha256),
                          ("manifest_sha256", manifest_sha256)):
        _hash(expected)
        if document[key] != expected:
            raise ValueError(f"wrong {key}")
    return document


def _iou(a, b):
    intersection = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - intersection
    return intersection / union if union else 0.0


def score_evidence(document, threshold: float, iou_min: float = 0.5):
    """Rematch saved predictions without importing the inference/evaluation stack."""
    validate(document)
    if not document["score_floor"] <= _number(threshold) <= 1 or not 0 < _number(iou_min) <= 1:
        raise ValueError("threshold below saved floor or invalid IoU")
    positive = negative = found = false_images = tp = fp = fn = 0
    per_image = []
    for row in document["records"]:
        truth = row["truth"]
        matched = set()
        false_boxes = 0
        for prediction in sorted(row["predictions"], key=lambda p: -p["score"]):
            if prediction["score"] < threshold:
                continue
            # Same registered greedy ordering, independently implemented.
            candidates = [(i, _iou(box, prediction["box"])) for i, box in enumerate(truth) if i not in matched]
            best = max(candidates, key=lambda item: item[1], default=(None, 0.0))
            if best[0] is not None and best[1] >= iou_min:
                matched.add(best[0])
            else:
                false_boxes += 1
        if truth:
            positive += 1
            found += bool(matched)
        else:
            negative += 1
            false_images += false_boxes > 0
        tp += len(matched)
        fp += false_boxes
        fn += len(truth) - len(matched)
        per_image.append({"image_id": row["image_id"], "matched_gt_boxes": len(matched), "fp_boxes": false_boxes})
    return {"threshold": threshold, "iou": iou_min, "positive_images": positive, "negative_images": negative,
            "found": found, "false_images": false_images, "tp": tp, "fp": fp, "fn": fn, "per_image": per_image}


def compare_evidence(baseline, candidate, threshold: float):
    """Compare identical payload identities; never silently intersect datasets."""
    validate(baseline)
    validate(candidate)
    for key in ("plan_sha256", "manifest_sha256", "class_index", "num_classes"):
        if baseline[key] != candidate[key]:
            raise ValueError("incompatible evidence provenance")
    identity = lambda row: {k: row[k] for k in ("image_id", "group", "image_sha256", "label_sha256", "width", "height", "truth")}
    a = {r["image_id"]: identity(r) for r in baseline["records"]}
    b = {r["image_id"]: identity(r) for r in candidate["records"]}
    if a != b:
        raise ValueError("image/label/group/coordinate identities differ")
    return {"status": "EXPLORATORY_REPLAY_NO_PROMOTION", "promotion_qualified": False,
            "baseline": score_evidence(baseline, threshold), "candidate": score_evidence(candidate, threshold)}

#!/usr/bin/env python
"""Evaluate the deployed knife ONNX model on human-reviewed CCTV frames.

The input JSONL is intentionally explicit and supports either still images
(`media`) or a frame inside a video (`media` + `timestamp_ms`). Paths are
resolved relative to the manifest file. Example:

    {"id":"cam1-0001","media":"clips/cam1.mp4","timestamp_ms":1200,
     "reviewed":true,
     "objects":[{"label":"knife","bbox":[120,80,185,210]}],
     "metadata":{"distance":"far","occlusion":"partial","lighting":"low",
                 "hard_negative":false}}

A negative/hard-negative frame has `objects: []`; set `hard_negative: true`
when it is a known confuser (phone, bottle, scissors, etc.). Every record must
be human-reviewed; the evaluator refuses unreviewed truth. Bounding
boxes are pixel-space [x1,y1,x2,y2]. For a still image, omit timestamp_ms.

The model threshold defaults to the shipped model manifest (knife-v2: 0.20).
The script never tunes on this dataset. False-positive hard negatives are
written to a review JSONL for mining; they are never relabeled automatically.

Inference uses the shared production-parity decoder and ONNX Runtime. This is
single-frame detection only, not person association or temporal knife alerts.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from pathlib import Path
from typing import Iterable

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from training.capture_predictions import MODEL_MANIFEST, capture_confidence  # noqa: E402
from training import evaluate_knife_candidates as parity  # noqa: E402

BREAKDOWN_FIELDS = ("distance", "occlusion", "lighting")
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
VIDEO_EXTENSIONS = {".mp4", ".avi", ".mov", ".mkv", ".webm"}


def validate_manifest_record(record: dict, line_number: int) -> None:
    if not isinstance(record, dict):
        raise ValueError(f"manifest line {line_number}: record must be an object")
    required = {"id", "media", "reviewed", "objects", "metadata"}
    missing = required - record.keys()
    if missing:
        raise ValueError(f"manifest line {line_number} missing fields: {sorted(missing)}")
    if record["reviewed"] is not True:
        raise ValueError(f"manifest line {line_number}: only reviewed=true human annotations may be evaluated")
    if not isinstance(record["objects"], list):
        raise ValueError(f"manifest line {line_number}: objects must be a list")
    for obj in record["objects"]:
        bbox = obj.get("bbox") if isinstance(obj, dict) else None
        if not isinstance(obj, dict) or obj.get("label") != "knife" or not isinstance(bbox, list) or len(bbox) != 4:
            raise ValueError(f"manifest line {line_number}: every knife object requires bbox [x1,y1,x2,y2]")
        if (not all(isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
                    for value in bbox) or bbox[0] < 0 or bbox[1] < 0
                or bbox[2] <= bbox[0] or bbox[3] <= bbox[1]):
            raise ValueError(f"manifest line {line_number}: bbox must be finite ordered pixel coordinates")
    metadata = record["metadata"]
    if not isinstance(metadata, dict):
        raise ValueError(f"manifest line {line_number}: metadata must be an object")
    for field in BREAKDOWN_FIELDS:
        if field not in metadata or not isinstance(metadata[field], str) or not metadata[field].strip():
            raise ValueError(f"manifest line {line_number}: metadata.{field} is required")


def _iou(left: list[float], right: list[float]) -> float:
    x1, y1 = max(left[0], right[0]), max(left[1], right[1])
    x2, y2 = min(left[2], right[2]), min(left[3], right[3])
    intersection = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    area_l = max(0.0, left[2] - left[0]) * max(0.0, left[3] - left[1])
    area_r = max(0.0, right[2] - right[0]) * max(0.0, right[3] - right[1])
    union = area_l + area_r - intersection
    return intersection / union if union else 0.0


def _counts(record: dict, iou_threshold: float) -> dict[str, int]:
    truth = list(record["truth"])
    predictions = list(record["predictions"])
    pairs = sorted(
        ((_iou(t, p[:4]), ti, pi) for ti, t in enumerate(truth) for pi, p in enumerate(predictions)),
        reverse=True,
    )
    matched_truth: set[int] = set()
    matched_predictions: set[int] = set()
    for overlap, ti, pi in pairs:
        if overlap < iou_threshold:
            break
        if ti not in matched_truth and pi not in matched_predictions:
            matched_truth.add(ti)
            matched_predictions.add(pi)
    return {
        "tp": len(matched_truth),
        "fp": len(predictions) - len(matched_predictions),
        "fn": len(truth) - len(matched_truth),
    }


def _metrics(counts: dict[str, int]) -> dict:
    tp, fp, fn = counts["tp"], counts["fp"], counts["fn"]
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {**counts, "precision": precision, "recall": recall, "f1": f1}


def evaluate_records(records: Iterable[dict], iou_threshold: float = 0.5) -> dict:
    if not math.isfinite(iou_threshold) or not 0 < iou_threshold <= 1:
        raise ValueError("IoU threshold must be finite and in (0, 1]")
    records = list(records)
    if not records:
        return {"status": "DATA_GAP", "reason": "no reviewed CCTV records supplied"}
    total = {"tp": 0, "fp": 0, "fn": 0}
    slices: dict[str, dict[str, dict[str, int]]] = {field: {} for field in BREAKDOWN_FIELDS}
    hard_negative_false_positives: list[str] = []
    for record in records:
        counts = _counts(record, iou_threshold)
        for key in total:
            total[key] += counts[key]
        metadata = record.get("metadata", {})
        for field in BREAKDOWN_FIELDS:
            value = str(metadata.get(field) or "unknown")
            bucket = slices[field].setdefault(value, {"tp": 0, "fp": 0, "fn": 0})
            for key in bucket:
                bucket[key] += counts[key]
        if metadata.get("hard_negative") is True and counts["fp"]:
            hard_negative_false_positives.append(record["id"])
    return {
        "status": "BENCHMARKED",
        **_metrics(total),
        "breakdowns": {
            field: {value: _metrics(counts) for value, counts in values.items()}
            for field, values in slices.items()
        },
        "hard_negative_false_positives": hard_negative_false_positives,
    }


def load_manifest(path: Path, require_media: bool = True) -> list[dict]:
    records = []
    ids = set()
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        record = json.loads(line)
        validate_manifest_record(record, line_number)
        if not isinstance(record["id"], str) or not record["id"].strip() or record["id"] in ids:
            raise ValueError(f"manifest line {line_number}: id must be a unique nonempty string")
        ids.add(record["id"])
        media = path.parent / record["media"]
        if require_media and (not media.exists() or media.stat().st_size == 0):
            raise ValueError(f"manifest line {line_number}: media file missing or empty: {record['media']}")
        if media.suffix.lower() not in IMAGE_EXTENSIONS | VIDEO_EXTENSIONS:
            raise ValueError(f"manifest line {line_number}: unsupported media extension")
        timestamp = record.get("timestamp_ms")
        if ((media.suffix.lower() in VIDEO_EXTENSIONS or timestamp is not None)
                and (isinstance(timestamp, bool) or not isinstance(timestamp, (int, float))
                     or not math.isfinite(timestamp) or timestamp < 0)):
            raise ValueError(f"manifest line {line_number}: timestamp_ms must be finite and nonnegative")
        records.append(record)
    return records


def _load_frame(media: Path, timestamp_ms: float | None):
    import cv2
    if media.suffix.lower() in IMAGE_EXTENSIONS:
        frame = cv2.imread(str(media))
    else:
        capture = cv2.VideoCapture(str(media))
        if timestamp_ms is not None:
            capture.set(cv2.CAP_PROP_POS_MSEC, float(timestamp_ms))
        ok, frame = capture.read()
        capture.release()
        if not ok:
            frame = None
    if frame is None:
        raise ValueError(f"cannot decode requested frame from {media}")
    return frame


def run_model(records: list[dict], manifest_path: Path, model_path: Path, confidence: float) -> list[dict]:
    import cv2
    import numpy as np
    import onnxruntime as ort

    confidence = capture_confidence(confidence)
    session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
    shape = session.get_inputs()[0].shape
    if len(shape) != 4 or shape[0:2] != [1, 3] or not isinstance(shape[-1], int) or shape[-2] != shape[-1]:
        raise ValueError("knife model must have a static square [1,3,H,W] input")
    size = shape[-1]
    output_shape = session.get_outputs()[0].shape
    if len(output_shape) != 3 or output_shape[0] != 1 or 5 not in output_shape[1:]:
        raise ValueError("knife model must expose raw single-class [1,5,N] or [1,N,5] output")
    evaluated = []
    for record in records:
        frame = _load_frame(manifest_path.parent / record["media"], record.get("timestamp_ms"))
        native_h, native_w = frame.shape[:2]
        if any(obj["bbox"][2] > native_w or obj["bbox"][3] > native_h for obj in record["objects"]):
            raise ValueError(f"{record['id']}: truth box exceeds native frame dimensions")
        if native_w > parity.DASHBOARD_MAX_WIDTH:
            frame = cv2.resize(frame, (parity.DASHBOARD_MAX_WIDTH,
                               round(native_h * parity.DASHBOARD_MAX_WIDTH / native_w)),
                               interpolation=cv2.INTER_AREA)
        height, width = frame.shape[:2]
        scale, draw_w, draw_h, pad_x, pad_y = parity.letterbox_geometry(size, width, height)
        canvas = np.full((size, size, 3), parity.LETTERBOX_FILL, dtype=np.uint8)
        canvas[pad_y:pad_y + draw_h, pad_x:pad_x + draw_w] = cv2.resize(
            frame, (draw_w, draw_h), interpolation=cv2.INTER_LINEAR)
        rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        tensor = np.ascontiguousarray(np.transpose(rgb, (2, 0, 1))[None])
        output = session.run(None, {session.get_inputs()[0].name: tensor})[0]
        decoded = parity.decode(output, scale, pad_x, pad_y, width, height, floor=confidence)
        # Labels use original media pixels, so undo the dashboard's width cap.
        predictions = [[box[0] * native_w / width, box[1] * native_h / height,
                        box[2] * native_w / width, box[3] * native_h / height, score]
                       for box, score in decoded]
        evaluated.append({
            "id": record["id"],
            "truth": [obj["bbox"] for obj in record["objects"]],
            "predictions": predictions,
            "metadata": record["metadata"],
            "media": record["media"],
            "timestamp_ms": record.get("timestamp_ms"),
        })
    return evaluated


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--model", type=Path, default=Path("public/models/knife/model.onnx"))
    parser.add_argument("--model-manifest", type=Path, default=MODEL_MANIFEST)
    parser.add_argument("--confidence", type=float,
                        help="Defaults to shipped manifest; do not tune on the evaluation set")
    parser.add_argument("--iou", type=float, default=0.5)
    parser.add_argument("--report", type=Path, default=Path("reports/cctv-knife-evaluation.json"))
    parser.add_argument("--hard-negatives", type=Path, default=Path("reports/cctv-knife-hard-negatives.jsonl"))
    args = parser.parse_args(argv)
    confidence = capture_confidence(args.confidence, args.model_manifest)
    if not math.isfinite(args.iou) or not 0 < args.iou <= 1:
        parser.error("--iou must be finite and in (0, 1]")

    records = load_manifest(args.manifest)
    if not records:
        print(json.dumps({"status": "DATA_GAP", "reason": "manifest has no reviewed records"}))
        return 2
    if not args.model.exists():
        raise SystemExit(f"deployed knife model missing: {args.model}")
    evaluated = run_model(records, args.manifest, args.model, confidence)
    report = {
        "model": str(args.model), "model_sha256": hashlib.sha256(args.model.read_bytes()).hexdigest(),
        "manifest_sha256": hashlib.sha256(args.manifest.read_bytes()).hexdigest(),
        "confidence": confidence, "iou_threshold": args.iou,
        "prediction_scope": "full_frame_detector_only", "alerts_enabled": False,
        "camera_alert_accuracy_verified": False,
        "record_count": len(evaluated), **evaluate_records(evaluated, args.iou),
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    hard_ids = set(report.get("hard_negative_false_positives", []))
    args.hard_negatives.parent.mkdir(parents=True, exist_ok=True)
    with args.hard_negatives.open("w", encoding="utf-8") as output:
        for record in evaluated:
            if record["id"] in hard_ids:
                output.write(json.dumps(record, ensure_ascii=False) + "\n")
    print(json.dumps({"status": report["status"], "report": str(args.report),
                      "hard_negatives": str(args.hard_negatives)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Offline threshold-sweep benchmark for labeled JSONL samples.

Each line must contain:
  sample_id: string
  session_key: string (used to reject cross-split leakage)
  split: train | val | test
  ground_truth: list[str] (classes present in the sample)
  predictions: list[{"label": str, "score": number in [0, 1]}]
  conditions: object with optional lighting/day|night, distance/near|medium|far,
              position/center|edge, and occluded/bool fields.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Iterable

THRESHOLDS = tuple(i / 10 for i in range(1, 10))
_REQUIRED = {"sample_id", "session_key", "split", "ground_truth", "predictions", "conditions"}
_CONDITIONS = {
    "lighting": {"day", "night"},
    "distance": {"near", "medium", "far"},
    "position": {"center", "edge"},
    "occluded": {True, False},
}


def _not_benchmarked(reason: str, **details: object) -> dict:
    return {"status": "NOT BENCHMARKED", "reason": reason, **details}


def _load(path: Path) -> tuple[list[dict] | None, dict | None]:
    if not path.exists():
        return None, _not_benchmarked("input file is missing")
    records = []
    try:
        for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if line.strip():
                value = json.loads(line)
                if not isinstance(value, dict):
                    raise ValueError("record must be an object")
                records.append(value)
    except (OSError, UnicodeError, json.JSONDecodeError, ValueError) as exc:
        return None, _not_benchmarked("invalid JSONL", error=str(exc), line=line_number)
    if not records:
        return None, _not_benchmarked("input file is empty")
    return records, None


def _schema_error(record: dict) -> str | None:
    missing = sorted(_REQUIRED - record.keys())
    if missing:
        return "missing fields: " + ", ".join(missing)
    if not all(isinstance(record[k], str) and record[k] for k in ("sample_id", "session_key")):
        return "sample_id and session_key must be non-empty strings"
    if record["split"] not in {"train", "val", "test"}:
        return "split must be train, val, or test"
    if not isinstance(record["ground_truth"], list) or not all(
        isinstance(label, str) and label for label in record["ground_truth"]
    ):
        return "ground_truth must be a list of non-empty labels"
    if not isinstance(record["predictions"], list):
        return "predictions must be a list"
    for prediction in record["predictions"]:
        if not isinstance(prediction, dict) or set(prediction) != {"label", "score"}:
            return "each prediction must contain only label and score"
        score = prediction["score"]
        if not isinstance(prediction["label"], str) or not prediction["label"]:
            return "prediction label must be a non-empty string"
        if isinstance(score, bool) or not isinstance(score, (int, float)) or not 0 <= score <= 1:
            return "prediction score must be a number from 0 to 1"
    conditions = record["conditions"]
    if not isinstance(conditions, dict):
        return "conditions must be an object"
    for key, value in conditions.items():
        if key not in _CONDITIONS or value not in _CONDITIONS[key]:
            return f"invalid condition {key}={value!r}"
    return None


def _metric(tp: int, fp: int, fn: int) -> dict:
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {"tp": tp, "fp": fp, "fn": fn, "precision": precision, "recall": recall, "f1": f1}


def _metrics(records: Iterable[dict], classes: list[str], threshold: float) -> dict:
    counts = {label: [0, 0, 0] for label in classes}
    for record in records:
        truth = set(record["ground_truth"])
        predicted = {
            p["label"] for p in record["predictions"] if p["score"] >= threshold
        }
        for label in classes:
            if label in truth and label in predicted:
                counts[label][0] += 1
            elif label in predicted:
                counts[label][1] += 1
            elif label in truth:
                counts[label][2] += 1
    return {label: _metric(*counts[label]) for label in classes}


def _slices(records: list[dict], classes: list[str], threshold: float) -> dict:
    result = {}
    for key, allowed in _CONDITIONS.items():
        for value in sorted(allowed, key=str):
            selected = [r for r in records if r["conditions"].get(key) == value]
            if selected:
                rendered = str(value).lower() if isinstance(value, bool) else value
                result[f"{key}={rendered}"] = {
                    "samples": len(selected),
                    "per_class": _metrics(selected, classes, threshold),
                }
    return result


def _camera_slices(records: list[dict], classes: list[str], threshold: float) -> dict:
    """Per-camera metrics.

    Kept separate from `_slices` rather than folded into `conditions`, because
    `conditions` validates its values against a fixed vocabulary and a camera id
    is free-form. Loosening that validation to fit cameras in would also let a
    typo through as a condition.

    A global average hides exactly the regression that matters most on a
    multi-camera install: a model that gains on one camera and loses badly on
    another averages out to an improvement and is worse to deploy. `camera_id` is
    optional in the schema, so records without one are simply not sliced rather
    than being pooled under a fabricated camera.
    """
    grouped: dict[str, list[dict]] = {}
    for record in records:
        camera = record.get("camera_id")
        if isinstance(camera, str) and camera:
            grouped.setdefault(camera, []).append(record)
    return {
        camera: {"samples": len(selected), "per_class": _metrics(selected, classes, threshold)}
        for camera, selected in sorted(grouped.items())
    }


def _markdown(result: dict) -> str:
    lines = ["# Model Evaluation", "", f"**Status:** {result['status']}", ""]
    if result["status"] != "BENCHMARKED":
        lines += [f"**Reason:** {result['reason']}", "", "No metrics were generated."]
        return "\n".join(lines) + "\n"
    lines += [f"Samples: {result['sample_count']}", "", "## Threshold sweep", "",
              "| Threshold | Class | Precision | Recall | F1 | FP | FN |",
              "|---:|---|---:|---:|---:|---:|---:|"]
    for threshold, evaluation in result["sweep"].items():
        for label, metric in evaluation["per_class"].items():
            lines.append(f"| {threshold} | {label} | {metric['precision']:.4f} | {metric['recall']:.4f} | {metric['f1']:.4f} | {metric['fp']} | {metric['fn']} |")
    lines += ["", "Condition-slice and per-camera metrics are available in `model-evaluation.json`."]
    return "\n".join(lines) + "\n"


def _write_reports(result: dict, output_dir: Path) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "model-evaluation.json").write_text(
        json.dumps(result, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    (output_dir / "model-evaluation.md").write_text(_markdown(result), encoding="utf-8")


def benchmark_file(path: Path, output_dir: Path | None = None) -> dict:
    """Validate and benchmark JSONL, optionally writing JSON and Markdown reports."""
    records, error = _load(Path(path))
    if error:
        result = error
    else:
        assert records is not None
        for index, record in enumerate(records, 1):
            problem = _schema_error(record)
            if problem:
                result = _not_benchmarked("schema validation failed", record=index, error=problem)
                break
        else:
            sessions: dict[str, set[str]] = {}
            for record in records:
                sessions.setdefault(record["session_key"], set()).add(record["split"])
            leakage = [
                {"session_key": key, "splits": sorted(splits)}
                for key, splits in sorted(sessions.items()) if len(splits) > 1
            ]
            if leakage:
                result = _not_benchmarked("session leakage detected", leakage=leakage)
            else:
                classes = sorted(
                    {label for r in records for label in r["ground_truth"]}
                    | {p["label"] for r in records for p in r["predictions"]}
                )
                if not classes:
                    result = _not_benchmarked("no ground-truth or prediction classes")
                else:
                    result = {
                        "status": "BENCHMARKED",
                        "schema_version": 1,
                        "sample_count": len(records),
                        "classes": classes,
                        "thresholds": list(THRESHOLDS),
                        "leakage_validation": "PASSED",
                        "sweep": {
                            f"{threshold:.2f}": {
                                "per_class": _metrics(records, classes, threshold),
                                "slices": _slices(records, classes, threshold),
                                "by_camera": _camera_slices(records, classes, threshold),
                            }
                            for threshold in THRESHOLDS
                        },
                    }
    if output_dir is not None:
        _write_reports(result, Path(output_dir))
    return result

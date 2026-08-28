"""Metrics for the production-pipeline golden-test benchmark.

This module scores end-to-end SYSTEM OUTPUT (whatever label/level the
production alert pipeline actually emits) against reviewed ground-truth
event annotations. It intentionally does NOT assume a trained classifier
exists — "predictions" here are alert events, which is exactly what the
current heuristic/rule-based VisionAI production path produces.

Golden annotations must never be auto-labeled or synthesized: every record
must carry reviewed=true and, when require_video_bytes=True, point at a
real, non-empty video file on disk. This is enforced here, not left to the
caller, so nothing downstream can silently score against fabricated data.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Iterable

REQUIRED_FIELDS = {"video", "start", "end", "label", "person_id", "source", "reviewed"}


def load_golden_annotations(path: Path, require_video_bytes: bool = False) -> list[dict]:
    path = Path(path)
    records: list[dict] = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        record = json.loads(line)
        missing = REQUIRED_FIELDS - record.keys()
        if missing:
            raise ValueError(f"annotation line {line_number} missing fields: {sorted(missing)}")
        if record["reviewed"] is not True:
            raise ValueError(
                f"annotation line {line_number} has reviewed={record['reviewed']!r}; "
                "only reviewed=true (human-approved) annotations may enter the golden test set"
            )
        if require_video_bytes:
            video_path = path.parent / record["video"]
            if not video_path.exists() or video_path.stat().st_size == 0:
                raise ValueError(
                    f"annotation line {line_number} references {record['video']!r} but "
                    "video file does not exist or is empty on disk"
                )
        records.append(record)
    return records


def _overlaps(a_start: float, a_end: float, b_start: float, b_end: float) -> bool:
    return a_start < b_end and b_start < a_end


def evaluate_events(
    truth: Iterable[dict],
    predicted: Iterable[dict],
    video_durations_s: dict[str, float],
) -> dict:
    truth = list(truth)
    predicted = list(predicted)
    if not truth:
        return {"status": "INSUFFICIENT REAL DATA", "reason": "golden annotations are empty"}

    classes = sorted({t["label"] for t in truth} | {p["label"] for p in predicted} | {"normal"})
    confusion = {c: {c2: 0 for c2 in classes} for c in classes}
    per_class = {c: {"tp": 0, "fp": 0, "fn": 0} for c in classes}

    matched_truth: set[int] = set()
    matched_pred: set[int] = set()

    for ti, t in enumerate(truth):
        if t["label"] == "normal":
            continue
        for pi, p in enumerate(predicted):
            if pi in matched_pred:
                continue
            if p["video"] != t["video"]:
                continue
            if not _overlaps(t["start"], t["end"], p["start"], p["end"]):
                continue
            matched_truth.add(ti)
            matched_pred.add(pi)
            if p["label"] == t["label"]:
                per_class[t["label"]]["tp"] += 1
            else:
                per_class[t["label"]]["fn"] += 1
                per_class.setdefault(p["label"], {"tp": 0, "fp": 0, "fn": 0})
                per_class[p["label"]]["fp"] += 1
            confusion[t["label"]][p["label"]] = confusion[t["label"]].get(p["label"], 0) + 1
            break
        else:
            per_class[t["label"]]["fn"] += 1
            confusion[t["label"]]["normal"] += 1

    false_alarms = 0
    for pi, p in enumerate(predicted):
        if pi in matched_pred:
            continue
        per_class.setdefault(p["label"], {"tp": 0, "fp": 0, "fn": 0})
        per_class[p["label"]]["fp"] += 1
        confusion["normal"][p["label"]] = confusion["normal"].get(p["label"], 0) + 1
        false_alarms += 1

    negative_seconds = sum(
        dur for video, dur in video_durations_s.items()
        if not any(t["video"] == video and t["label"] != "normal" for t in truth)
    )
    negative_hours = negative_seconds / 3600.0

    for c, counts in per_class.items():
        tp, fp, fn = counts["tp"], counts["fp"], counts["fn"]
        counts["precision"] = tp / (tp + fp) if tp + fp else 0.0
        counts["recall"] = tp / (tp + fn) if tp + fn else 0.0
        counts["f1"] = (
            2 * counts["precision"] * counts["recall"] / (counts["precision"] + counts["recall"])
            if counts["precision"] + counts["recall"] else 0.0
        )

    return {
        "status": "BENCHMARKED",
        "classes": classes,
        "per_class": per_class,
        "confusion_matrix": confusion,
        "false_alarms": false_alarms,
        "negative_hours": negative_hours,
        "false_alarms_per_hour": (false_alarms / negative_hours) if negative_hours > 0 else None,
    }

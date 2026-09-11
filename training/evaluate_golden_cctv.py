#!/usr/bin/env python
"""Validate and score reviewed golden CCTV annotations/predictions.

This is offline evaluation tooling. It does not run or modify production models,
thresholds, alert timing, or event schemas. Predictions are captured separately
and joined into the reviewed JSONL records before scoring.

Threshold sweeps are allowed only on development/validation. The final golden
test accepts one locked threshold to prevent tuning against test.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from collections import defaultdict
from pathlib import Path
from typing import Iterable

BEHAVIORS = {"posture", "phone_use", "knife"}
SPLITS = {"development", "validation", "final_test"}
BREAKDOWN_FIELDS = ("distance", "occlusion", "lighting")
POSTURE_LABELS = {"standing", "sitting"}
PHONE_LABELS = {"using_phone", "not_using_phone"}
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".bmp", ".webp"}

# Checked automatically when present, because the failure this guards against
# is silent: a model scored on its own training images reports near-perfect
# precision and nothing in the output looks wrong. Requiring a flag would mean
# forgetting the flag produces a confident, invalid number.
DEFAULT_TRAINING_CORPORA = (Path("datasets/yolo-knife/images"),)


def _finite_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _valid_bbox(box: object) -> bool:
    return (
        isinstance(box, list) and len(box) == 4
        and all(_finite_number(value) for value in box)
        and box[2] > box[0] and box[3] > box[1]
    )


def validate_record(record: dict, line_number: int = 1) -> None:
    required = {
        "schema_version", "sample_id", "split", "session_id", "video_id",
        "media_path", "timestamp_ms", "behavior", "ground_truth", "prediction",
        "camera", "near_duplicate_group", "notes", "provenance", "review",
    }
    missing = required - record.keys()
    if missing:
        raise ValueError(f"line {line_number}: missing fields {sorted(missing)}")
    if record["schema_version"] != "1.0":
        raise ValueError(f"line {line_number}: unsupported schema_version")
    for field in ("sample_id", "session_id", "video_id", "media_path", "near_duplicate_group"):
        if not isinstance(record[field], str) or not record[field].strip():
            raise ValueError(f"line {line_number}: {field} must be a non-empty string")
    if record["split"] not in SPLITS:
        raise ValueError(f"line {line_number}: split must be one of {sorted(SPLITS)}")
    if record["behavior"] not in BEHAVIORS:
        raise ValueError(f"line {line_number}: unsupported behavior {record['behavior']!r}")
    if not _finite_number(record["timestamp_ms"]) or record["timestamp_ms"] < 0:
        raise ValueError(f"line {line_number}: timestamp_ms must be finite and non-negative")

    camera = record["camera"]
    if not isinstance(camera, dict):
        raise ValueError(f"line {line_number}: camera must be an object")
    valid_distance = {"near", "medium", "far", "unknown"}
    valid_occlusion = {"none", "partial", "heavy", "unknown"}
    valid_lighting = {"daylight", "indoor", "low_light", "backlit", "mixed", "unknown"}
    for field, valid in (("distance", valid_distance), ("occlusion", valid_occlusion), ("lighting", valid_lighting)):
        if not isinstance(camera.get(field), str) or not camera[field].strip():
            raise ValueError(f"line {line_number}: camera.{field} is required")
        if camera[field] not in valid:
            raise ValueError(f"line {line_number}: camera.{field} must be one of {sorted(valid)}")
    if not isinstance(camera.get("camera_id"), str) or not camera["camera_id"].strip():
        raise ValueError(f"line {line_number}: camera.camera_id is required")
    if not isinstance(camera.get("view"), str) or not camera["view"].strip():
        raise ValueError(f"line {line_number}: camera.view is required")

    provenance = record["provenance"]
    if not isinstance(provenance, dict) or provenance.get("usable") is not True:
        raise ValueError(f"line {line_number}: provenance.usable must be true")
    for field in ("source", "license"):
        if not isinstance(provenance.get(field), str) or not provenance[field].strip():
            raise ValueError(f"line {line_number}: provenance.{field} is required")
    review = record["review"]
    if not isinstance(review, dict) or review.get("status") != "approved":
        raise ValueError(f"line {line_number}: only approved human review is measurable")
    for field in ("reviewer", "reviewed_at"):
        if not isinstance(review.get(field), str) or not review[field].strip():
            raise ValueError(f"line {line_number}: review.{field} is required")

    truth = record["ground_truth"]
    predictions = record["prediction"]
    if not isinstance(truth, list) or not isinstance(predictions, list):
        raise ValueError(f"line {line_number}: ground_truth and prediction must be arrays")
    allowed = POSTURE_LABELS if record["behavior"] == "posture" else PHONE_LABELS if record["behavior"] == "phone_use" else {"knife"}
    for kind, entries in (("ground_truth", truth), ("prediction", predictions)):
        for entry in entries:
            if not isinstance(entry, dict) or entry.get("label") not in allowed:
                raise ValueError(f"line {line_number}: invalid {kind} label")
            if not _valid_bbox(entry.get("bbox")):
                raise ValueError(f"line {line_number}: every {kind} entry requires ordered pixel bbox")
            if record["behavior"] != "knife" and not (entry.get("person_id") or entry.get("track_id")):
                raise ValueError(f"line {line_number}: posture/phone entries require person_id or track_id")
            if kind == "prediction" and not _finite_number(entry.get("confidence")):
                raise ValueError(f"line {line_number}: prediction confidence must be finite")


def validate_dataset(records: Iterable[dict]) -> None:
    records = list(records)
    ids: set[str] = set()
    group_splits: dict[str, dict[str, set[str]]] = {
        "video_id": defaultdict(set),
        "session_id": defaultdict(set),
        "near_duplicate_group": defaultdict(set),
    }
    for line_number, record in enumerate(records, 1):
        validate_record(record, line_number)
        if record["sample_id"] in ids:
            raise ValueError(f"duplicate sample_id {record['sample_id']!r}")
        ids.add(record["sample_id"])
        for field, groups in group_splits.items():
            groups[record[field]].add(record["split"])
    for field, groups in group_splits.items():
        for group, splits in groups.items():
            if len(splits) > 1:
                raise ValueError(f"{field} {group!r} appears in multiple splits: {sorted(splits)}")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def hash_corpus(roots: Iterable[Path]) -> dict[str, Path]:
    """Content hash of every image under the given roots.

    Hashing rather than comparing paths is deliberate: dataset preparation
    renames files (Knife_scenario_1.png became cctv-<hash>.png), so a path
    comparison finds no overlap on data that is byte-for-byte identical.
    """
    corpus: dict[str, Path] = {}
    for root in roots:
        if not root.exists():
            continue
        for path in sorted(root.rglob("*")):
            if path.is_file() and path.suffix.lower() in IMAGE_SUFFIXES:
                corpus.setdefault(_sha256(path), path)
    return corpus


def find_training_overlap(records: Iterable[dict], roots: Iterable[Path]) -> dict:
    """Evaluation samples whose pixels also appear in the model's training set.

    validate_dataset already stops one video_id spanning two splits, but that
    only keeps the golden set honest against itself. It says nothing about
    whether the model was fitted on these exact frames, which is the leak that
    actually inflates the score.
    """
    roots = list(roots)
    records = list(records)
    corpus = hash_corpus(roots)
    overlap: list[dict] = []
    unreadable: list[str] = []
    for record in records:
        media = Path(record.get("media_path", ""))
        if not media.is_file():
            # Reported rather than ignored: a manifest pointing at files that
            # are gone cannot be cleared of leakage, and silently passing it
            # would defeat the check.
            unreadable.append(record["sample_id"])
            continue
        match = corpus.get(_sha256(media))
        if match is not None:
            overlap.append({
                "sample_id": record["sample_id"],
                "split": record["split"],
                "media_path": str(media),
                "training_file": str(match),
            })
    by_split: dict[str, int] = defaultdict(int)
    for item in overlap:
        by_split[item["split"]] += 1
    return {
        "corpus_roots": [str(root) for root in roots],
        "corpus_size": len(corpus),
        "checked": len(records),
        "overlap_count": len(overlap),
        "overlap_by_split": dict(sorted(by_split.items())),
        "unreadable_sample_ids": unreadable,
        "overlap": overlap,
    }


def load_jsonl(path: Path) -> list[dict]:
    records = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        record = json.loads(line)
        validate_record(record, line_number)
        records.append(record)
    validate_dataset(records)
    return records


def _iou(left: list[float], right: list[float]) -> float:
    x1, y1 = max(left[0], right[0]), max(left[1], right[1])
    x2, y2 = min(left[2], right[2]), min(left[3], right[3])
    intersection = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    area_left = (left[2] - left[0]) * (left[3] - left[1])
    area_right = (right[2] - right[0]) * (right[3] - right[1])
    union = area_left + area_right - intersection
    return intersection / union if union else 0.0


def _metrics(tp: int, fp: int, fn: int, tn: int = 0) -> dict:
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {"tp": tp, "fp": fp, "fn": fn, "tn": tn, "precision": precision, "recall": recall, "f1": f1}


def _entry_key(entry: dict) -> str | None:
    value = entry.get("person_id") or entry.get("track_id")
    return str(value) if value is not None else None


def _pair_people(truth: list[dict], predictions: list[dict], iou_threshold: float = 0.3):
    pairs: list[tuple[dict, dict | None]] = []
    unused = set(range(len(predictions)))
    for item in truth:
        key = _entry_key(item)
        chosen = next((index for index in unused if key and _entry_key(predictions[index]) == key), None)
        if chosen is None:
            candidates = [(_iou(item["bbox"], predictions[index]["bbox"]), index) for index in unused]
            if candidates:
                overlap, index = max(candidates)
                if overlap >= iou_threshold:
                    chosen = index
        prediction = predictions[chosen] if chosen is not None else None
        if chosen is not None:
            unused.remove(chosen)
        pairs.append((item, prediction))
    return pairs, [predictions[index] for index in sorted(unused)]


def _binary_phone_counts(record: dict, threshold: float) -> dict[str, int]:
    predictions = [entry for entry in record["prediction"] if entry["confidence"] >= threshold]
    pairs, unmatched = _pair_people(record["ground_truth"], predictions)
    counts = {"tp": 0, "fp": 0, "fn": 0, "tn": 0}
    for truth, prediction in pairs:
        actual = truth["label"] == "using_phone"
        predicted = bool(prediction and prediction["label"] == "using_phone")
        key = "tp" if actual and predicted else "fn" if actual else "fp" if predicted else "tn"
        counts[key] += 1
    counts["fp"] += sum(entry["label"] == "using_phone" for entry in unmatched)
    return counts


def _accumulate(target: dict[str, int], counts: dict[str, int]) -> None:
    for key in ("tp", "fp", "fn", "tn"):
        target[key] += counts.get(key, 0)


def _phone_report(records: list[dict], threshold: float) -> dict:
    total = {"tp": 0, "fp": 0, "fn": 0, "tn": 0}
    breakdowns = {field: defaultdict(lambda: {"tp": 0, "fp": 0, "fn": 0, "tn": 0}) for field in BREAKDOWN_FIELDS}
    per_track: dict[str, dict[str, int]] = defaultdict(lambda: {"tp": 0, "fp": 0, "fn": 0, "tn": 0})
    track_observations: dict[str, list[tuple[float, str]]] = defaultdict(list)
    for record in records:
        predictions = [entry for entry in record["prediction"] if entry["confidence"] >= threshold]
        pairs, unmatched = _pair_people(record["ground_truth"], predictions)
        counts = {"tp": 0, "fp": 0, "fn": 0, "tn": 0}
        for truth, prediction in pairs:
            actual = truth["label"] == "using_phone"
            predicted = bool(prediction and prediction["label"] == "using_phone")
            outcome = "tp" if actual and predicted else "fn" if actual else "fp" if predicted else "tn"
            counts[outcome] += 1
            track = str(truth.get("track_id") or truth.get("person_id"))
            track_key = f"{record['video_id']}:{track}"
            per_track[track_key][outcome] += 1
            track_observations[track_key].append((record["timestamp_ms"], outcome))
        for prediction in unmatched:
            if prediction["label"] != "using_phone":
                continue
            counts["fp"] += 1
            track = str(prediction.get("track_id") or prediction.get("person_id") or f"unmatched-{record['sample_id']}")
            track_key = f"{record['video_id']}:{track}"
            per_track[track_key]["fp"] += 1
            track_observations[track_key].append((record["timestamp_ms"], "fp"))
        _accumulate(total, counts)
        for field in BREAKDOWN_FIELDS:
            _accumulate(breakdowns[field][record["camera"][field]], counts)
    false_alert_duration_ms = 0.0
    for observations in track_observations.values():
        observations.sort()
        for previous, current in zip(observations, observations[1:]):
            if previous[1] == current[1] == "fp":
                false_alert_duration_ms += current[0] - previous[0]
    report = _metrics(**total)
    report["breakdowns"] = {field: {bucket: _metrics(**counts) for bucket, counts in values.items()} for field, values in breakdowns.items()}
    report["per_track"] = {track: _metrics(**counts) for track, counts in sorted(per_track.items())}
    report["temporal"] = {
        "track_count": len(per_track),
        "false_alert_duration_ms": false_alert_duration_ms,
        "duration_definition": "sum of intervals between consecutive false-positive observations on the same track",
    }
    return report


def _posture_report(records: list[dict], threshold: float) -> dict:
    confusion = {actual: {predicted: 0 for predicted in (*sorted(POSTURE_LABELS), "missing")} for actual in sorted(POSTURE_LABELS)}
    per_class = {label: {"tp": 0, "fp": 0, "fn": 0, "tn": 0} for label in POSTURE_LABELS}
    tracks: dict[tuple[str, str], list[tuple[float, str, str | None]]] = defaultdict(list)
    for record in records:
        predictions = [entry for entry in record["prediction"] if entry["confidence"] >= threshold]
        pairs, _ = _pair_people(record["ground_truth"], predictions)
        for truth, prediction in pairs:
            actual = truth["label"]
            predicted = prediction["label"] if prediction else "missing"
            confusion[actual][predicted] += 1
            for label, counts in per_class.items():
                is_actual, is_predicted = actual == label, predicted == label
                counts["tp" if is_actual and is_predicted else "fn" if is_actual else "fp" if is_predicted else "tn"] += 1
            track = str(truth.get("track_id") or truth.get("person_id"))
            tracks[(record["video_id"], track)].append((record["timestamp_ms"], actual, None if predicted == "missing" else predicted))
    truth_flips = prediction_flips = unstable_flips = 0
    per_track = {}
    for key, observations in tracks.items():
        observations.sort()
        correct = sum(predicted == actual for _, actual, predicted in observations)
        missing = sum(predicted is None for _, _, predicted in observations)
        per_track[f"{key[0]}:{key[1]}"] = {
            "observations": len(observations),
            "correct": correct,
            "incorrect": len(observations) - correct,
            "missing": missing,
        }
        for previous, current in zip(observations, observations[1:]):
            truth_flips += previous[1] != current[1]
            if previous[2] is not None and current[2] is not None and previous[2] != current[2]:
                prediction_flips += 1
                unstable_flips += previous[1] == current[1]
    return {
        "confusion": confusion,
        "per_class": {label: _metrics(**counts) for label, counts in sorted(per_class.items())},
        "per_track": dict(sorted(per_track.items())),
        "temporal": {"track_count": len(tracks), "truth_flips": truth_flips, "prediction_flips": prediction_flips, "unstable_prediction_flips": unstable_flips},
    }


def _knife_counts(record: dict, threshold: float, iou_threshold: float) -> dict[str, int]:
    truth = record["ground_truth"]
    predictions = [entry for entry in record["prediction"] if entry["confidence"] >= threshold]
    candidates = sorted(((_iou(t["bbox"], p["bbox"]), ti, pi) for ti, t in enumerate(truth) for pi, p in enumerate(predictions)), reverse=True)
    matched_truth: set[int] = set()
    matched_predictions: set[int] = set()
    for overlap, truth_index, prediction_index in candidates:
        if overlap < iou_threshold:
            break
        if truth_index not in matched_truth and prediction_index not in matched_predictions:
            matched_truth.add(truth_index)
            matched_predictions.add(prediction_index)
    return {
        "tp": len(matched_truth), "fp": len(predictions) - len(matched_predictions),
        "fn": len(truth) - len(matched_truth),
        "tn": int(not truth and not predictions),
    }


def _knife_at_threshold(records: list[dict], threshold: float, iou_threshold: float) -> dict:
    total = {"tp": 0, "fp": 0, "fn": 0, "tn": 0}
    breakdowns = {field: defaultdict(lambda: {"tp": 0, "fp": 0, "fn": 0, "tn": 0}) for field in BREAKDOWN_FIELDS}
    for record in records:
        counts = _knife_counts(record, threshold, iou_threshold)
        _accumulate(total, counts)
        for field in BREAKDOWN_FIELDS:
            _accumulate(breakdowns[field][record["camera"][field]], counts)
    report = _metrics(**total)
    report["breakdowns"] = {field: {bucket: _metrics(**counts) for bucket, counts in values.items()} for field, values in breakdowns.items()}
    return report


def evaluate_golden(records: Iterable[dict], split: str, thresholds: list[float] | None = None, iou_threshold: float = 0.5) -> dict:
    records = list(records)
    validate_dataset(records)
    selected = [record for record in records if record["split"] == split]
    if not selected:
        return {"status": "DATA_GAP", "split": split, "reason": "no approved records in requested split"}
    thresholds = thresholds or [0.45]
    if split == "final_test" and len(thresholds) != 1:
        raise ValueError("final_test accepts exactly one locked threshold; sweeps are development/validation only")
    if any(not _finite_number(value) or not 0 <= value <= 1 for value in thresholds):
        raise ValueError("thresholds must be finite values in [0,1]")
    behaviors: dict[str, dict] = {}
    for behavior in sorted({record["behavior"] for record in selected}):
        items = [record for record in selected if record["behavior"] == behavior]
        if behavior == "posture":
            behaviors[behavior] = _posture_report(items, thresholds[0])
        elif behavior == "phone_use":
            behaviors[behavior] = _phone_report(items, thresholds[0])
        else:
            reports = {str(value): _knife_at_threshold(items, value, iou_threshold) for value in thresholds}
            behaviors[behavior] = {"iou_threshold": iou_threshold, "thresholds": reports}
    return {"status": "BENCHMARKED", "split": split, "sample_count": len(selected), "behaviors": behaviors}


def mine_errors(records: Iterable[dict], threshold: float = 0.45, iou_threshold: float = 0.5) -> list[dict]:
    errors = []
    for record in records:
        buckets = list(record.get("error_tags") or [])
        kind = None
        if record["behavior"] == "posture":
            pairs, _ = _pair_people(record["ground_truth"], [p for p in record["prediction"] if p["confidence"] >= threshold])
            mismatches = [(t["label"], p["label"] if p else "missing") for t, p in pairs if not p or t["label"] != p["label"]]
            if mismatches:
                kind = "hard_positive"
                buckets += [f"{actual}_predicted_{predicted}" for actual, predicted in mismatches]
        elif record["behavior"] == "phone_use":
            counts = _binary_phone_counts(record, threshold)
            if counts["fp"]:
                kind = "hard_negative"
            elif counts["fn"]:
                kind = "hard_positive"
        else:
            counts = _knife_counts(record, threshold, iou_threshold)
            if counts["fp"]:
                kind = "hard_negative"
            elif counts["fn"]:
                kind = "hard_positive"
        if kind:
            errors.append({
                "sample_id": record["sample_id"], "split": record["split"],
                "behavior": record["behavior"], "kind": kind,
                "buckets": sorted(set(buckets)), "video_id": record["video_id"],
                "timestamp_ms": record["timestamp_ms"], "media_path": record["media_path"],
            })
    return sorted(errors, key=lambda item: (item["behavior"], item["sample_id"]))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--split", required=True, choices=sorted(SPLITS))
    parser.add_argument("--thresholds", default="0.45", help="comma-separated; only one allowed for final_test")
    parser.add_argument("--iou", type=float, default=0.5)
    parser.add_argument("--report", type=Path, default=Path("reports/golden-cctv-evaluation.json"))
    parser.add_argument("--errors", type=Path, default=Path("reports/golden-cctv-errors.jsonl"))
    parser.add_argument(
        "--training-corpus",
        type=Path,
        action="append",
        default=None,
        help="image roots the scored model was trained on; defaults to %s" % ", ".join(str(p) for p in DEFAULT_TRAINING_CORPORA),
    )
    parser.add_argument(
        "--allow-training-overlap",
        action="store_true",
        help="score anyway when evaluation images appear in the training corpus. The result is not a generalisation measure; use only to inspect a known-contaminated set.",
    )
    args = parser.parse_args()
    records = load_jsonl(args.manifest)
    thresholds = [float(value) for value in args.thresholds.split(",")]
    result = evaluate_golden(records, args.split, thresholds, args.iou)

    corpora = args.training_corpus if args.training_corpus is not None else list(DEFAULT_TRAINING_CORPORA)
    leakage = find_training_overlap([r for r in records if r["split"] == args.split], corpora)
    result["training_leakage"] = leakage
    if leakage["overlap_count"] and not args.allow_training_overlap:
        # Downgrade rather than crash. The report is the durable evidence, and
        # a contaminated run is worth keeping on disk so the next person can
        # see exactly which samples were compromised.
        result["status"] = "LEAKED"
        result["reason"] = (
            f"{leakage['overlap_count']} of {leakage['checked']} scored samples are byte-identical to images in "
            f"the training corpus; the metrics below measure recall of memorised data, not generalisation"
        )
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    mined = mine_errors([record for record in records if record["split"] == args.split], thresholds[0], args.iou)
    with args.errors.open("w", encoding="utf-8") as output:
        for item in mined:
            output.write(json.dumps(item, ensure_ascii=False, sort_keys=True) + "\n")
    print(json.dumps({
        "status": result["status"],
        "report": str(args.report),
        "errors": str(args.errors),
        "error_count": len(mined),
        "training_overlap": leakage["overlap_count"],
    }))
    return 0 if result["status"] == "BENCHMARKED" else 2


if __name__ == "__main__":
    raise SystemExit(main())

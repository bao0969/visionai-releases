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
from itertools import pairwise
from pathlib import Path
from typing import Iterable

BEHAVIORS = {"posture", "phone_use", "knife"}
SPLITS = {"development", "validation", "final_test"}
BREAKDOWN_FIELDS = ("distance", "occlusion", "lighting")
POSTURE_LABELS = {"standing", "sitting"}
PHONE_LABELS = {"using_phone", "not_using_phone"}
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".bmp", ".webp"}

# Whether inference actually produced this record's predictions. An empty
# `prediction` list is a legitimate true negative only when the model ran and
# found nothing; if it never ran, or crashed, the same empty list would be scored
# as a correct rejection and silently improve precision. The two cases are not
# distinguishable from the data, so they have to be recorded.
PREDICTION_STATUSES = {"ran", "not_run", "skipped", "failed"}

# Reported statuses, most severe first. Only BENCHMARKED may support a promotion
# decision; everything else says what is missing and why.
STATUS_PRECEDENCE = ("UNVERIFIED", "LEAKED", "DATA_GAP", "BENCHMARKED")

# Hamming distance between 64-bit difference hashes below which two images are
# the same picture re-encoded, resized or re-saved in another format. Exact
# content hashing catches a rename; it does not catch a JPEG of a PNG, which is
# all it takes for a training image to be scored as held out.
NEAR_DUPLICATE_MAX_DISTANCE = 6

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
    if "prediction_status" in record and record["prediction_status"] not in PREDICTION_STATUSES:
        raise ValueError(
            f"line {line_number}: prediction_status must be one of {sorted(PREDICTION_STATUSES)}"
        )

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


def _difference_hash(path: Path) -> str | None:
    """64-bit difference hash of an image, or None if it cannot be decoded.

    Returning None rather than a placeholder matters: the caller reports
    "near-duplicate checking unavailable" instead of "no near duplicates found".
    """
    try:
        from PIL import Image
    except Exception:
        return None
    try:
        with Image.open(path) as image:
            small = image.convert("L").resize((9, 8), Image.Resampling.LANCZOS)
            # tobytes() on an 8-bit greyscale image is one byte per pixel in row
            # order, and unlike getdata() it is stable across Pillow versions.
            pixels = list(small.tobytes())
    except Exception:
        return None
    bits = 0
    for row in range(8):
        for column in range(8):
            left = pixels[row * 9 + column]
            right = pixels[row * 9 + column + 1]
            bits = (bits << 1) | (1 if left > right else 0)
    return f"{bits:016x}"


def _hamming(left: str, right: str) -> int:
    return bin(int(left, 16) ^ int(right, 16)).count("1")


def index_corpus(roots: Iterable[Path]) -> dict:
    """Content hash and perceptual hash of every image under the given roots.

    Hashing rather than comparing paths is deliberate: dataset preparation
    renames files (Knife_scenario_1.png became cctv-<hash>.png), so a path
    comparison finds no overlap on data that is byte-for-byte identical. The
    perceptual hash extends that to copies that are not byte-identical at all —
    a re-encode, a resize, a format change.

    `missing_roots` is reported rather than skipped: a corpus directory that is
    not on this machine means the leakage check did not run, which is not the same
    answer as "the evaluation data is clean".
    """
    by_sha: dict[str, Path] = {}
    by_phash: list[tuple[str, Path]] = []
    missing_roots: list[str] = []
    undecodable = 0
    for root in roots:
        if not root.exists():
            missing_roots.append(str(root))
            continue
        for path in sorted(root.rglob("*")):
            if not path.is_file() or path.suffix.lower() not in IMAGE_SUFFIXES:
                continue
            by_sha.setdefault(_sha256(path), path)
            phash = _difference_hash(path)
            if phash is None:
                undecodable += 1
            else:
                by_phash.append((phash, path))
    # Reproducible identity for the exact corpus this run was checked against, so
    # a later report cannot be attributed to a corpus that has since changed.
    manifest = hashlib.sha256()
    for digest in sorted(by_sha):
        manifest.update(digest.encode("ascii"))
    return {
        "by_sha": by_sha,
        "by_phash": by_phash,
        "missing_roots": missing_roots,
        "undecodable": undecodable,
        "manifest_sha256": manifest.hexdigest(),
    }


def hash_corpus(roots: Iterable[Path]) -> dict[str, Path]:
    """Content-hash view of `index_corpus`, kept for callers that only need it."""
    return index_corpus(roots)["by_sha"]


def load_training_manifest(path: Path | None) -> dict:
    """Group identities the model was trained on: source videos, recording
    sessions and near-duplicate groups.

    Frame-level hashing cannot see this kind of leak. Two different frames of the
    same recording are not independent samples, so a test split that shares a
    video or a session with training measures memorisation of that scene even
    though no single image matches.
    """
    empty = {"video_ids": set(), "session_ids": set(), "near_duplicate_groups": set()}
    if path is None:
        return empty
    payload = json.loads(path.read_text(encoding="utf-8"))
    return {
        key: {str(value) for value in payload.get(key, [])}
        for key in empty
    }


def find_training_overlap(
    records: Iterable[dict],
    roots: Iterable[Path],
    training_manifest: dict | None = None,
) -> dict:
    """Evaluation samples whose pixels, or whose source recording, also appear in
    the model's training set.

    validate_dataset already stops one video_id spanning two splits, but that
    only keeps the golden set honest against itself. It says nothing about
    whether the model was fitted on these exact frames, which is the leak that
    actually inflates the score.
    """
    roots = list(roots)
    records = list(records)
    corpus = index_corpus(roots)
    groups = training_manifest or {"video_ids": set(), "session_ids": set(), "near_duplicate_groups": set()}
    overlap: list[dict] = []
    near_duplicate: list[dict] = []
    unreadable: list[str] = []
    undecodable_samples: list[str] = []
    for record in records:
        media = Path(record.get("media_path", ""))
        if not media.is_file():
            # Reported rather than ignored: a manifest pointing at files that
            # are gone cannot be cleared of leakage, and silently passing it
            # would defeat the check.
            unreadable.append(record["sample_id"])
            continue
        match = corpus["by_sha"].get(_sha256(media))
        if match is not None:
            overlap.append({
                "sample_id": record["sample_id"],
                "split": record["split"],
                "media_path": str(media),
                "training_file": str(match),
            })
            continue
        phash = _difference_hash(media)
        if phash is None:
            undecodable_samples.append(record["sample_id"])
            continue
        best = None
        for candidate_hash, candidate_path in corpus["by_phash"]:
            distance = _hamming(phash, candidate_hash)
            if best is None or distance < best[0]:
                best = (distance, candidate_path)
        if best is not None and best[0] <= NEAR_DUPLICATE_MAX_DISTANCE:
            near_duplicate.append({
                "sample_id": record["sample_id"],
                "split": record["split"],
                "media_path": str(media),
                "training_file": str(best[1]),
                "hamming_distance": best[0],
            })

    group_overlap = {
        "video_id": sorted({r["video_id"] for r in records if str(r.get("video_id")) in groups["video_ids"]}),
        "session_id": sorted({r["session_id"] for r in records if str(r.get("session_id")) in groups["session_ids"]}),
        "near_duplicate_group": sorted({
            r["near_duplicate_group"] for r in records
            if str(r.get("near_duplicate_group")) in groups["near_duplicate_groups"]
        }),
    }

    by_split: dict[str, int] = defaultdict(int)
    for item in overlap:
        by_split[item["split"]] += 1
    return {
        "corpus_roots": [str(root) for root in roots],
        "corpus_size": len(corpus["by_sha"]),
        "corpus_manifest_sha256": corpus["manifest_sha256"],
        "missing_corpus_roots": corpus["missing_roots"],
        # False means the near-duplicate check did not run. Reported separately
        # from "found nothing", which is a different claim.
        "near_duplicate_check_available": bool(corpus["by_phash"]) or not corpus["by_sha"],
        "corpus_undecodable_files": corpus["undecodable"],
        "checked": len(records),
        "overlap_count": len(overlap),
        "overlap_by_split": dict(sorted(by_split.items())),
        "unreadable_sample_ids": unreadable,
        "undecodable_sample_ids": undecodable_samples,
        "overlap": overlap,
        "near_duplicate_count": len(near_duplicate),
        "near_duplicate": near_duplicate,
        "group_overlap": group_overlap,
        "group_overlap_count": sum(len(value) for value in group_overlap.values()),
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
        for previous, current in pairwise(observations):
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
        for previous, current in pairwise(observations):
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


def describe_coverage(records: list[dict], scorable: list[dict]) -> dict:
    """How much of the split actually produced a measurable result, and along
    which conditions. A metric without this is a number with no denominator."""
    by_status: dict[str, int] = defaultdict(int)
    for record in records:
        by_status[record.get("prediction_status", "ran")] += 1
    buckets = {field: defaultdict(int) for field in BREAKDOWN_FIELDS}
    by_behavior: dict[str, int] = defaultdict(int)
    for record in scorable:
        by_behavior[record["behavior"]] += 1
        for field in BREAKDOWN_FIELDS:
            buckets[field][record["camera"][field]] += 1
    return {
        "total_in_split": len(records),
        "scored": len(scorable),
        "by_prediction_status": dict(sorted(by_status.items())),
        "by_behavior": dict(sorted(by_behavior.items())),
        "by_condition": {field: dict(sorted(values.items())) for field, values in buckets.items()},
        "videos": len({record["video_id"] for record in scorable}),
        "sessions": len({record["session_id"] for record in scorable}),
    }


def evaluate_golden(records: Iterable[dict], split: str, thresholds: list[float] | None = None, iou_threshold: float = 0.5) -> dict:
    records = list(records)
    validate_dataset(records)
    selected = [record for record in records if record["split"] == split]
    if not selected:
        return {
            "status": "DATA_GAP",
            "split": split,
            "reason": "no approved records in requested split",
            "coverage": describe_coverage([], []),
        }
    # Records whose inference never ran, was skipped, or failed are excluded. An
    # empty prediction from a crashed run would otherwise be scored as a correct
    # rejection, which makes precision rise when the pipeline breaks.
    scorable = [record for record in selected if record.get("prediction_status", "ran") == "ran"]
    coverage = describe_coverage(selected, scorable)
    if not scorable:
        return {
            "status": "DATA_GAP",
            "split": split,
            "reason": "no record in this split has a completed inference result",
            "coverage": coverage,
        }
    selected = scorable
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
    return {
        "status": "BENCHMARKED",
        "split": split,
        "sample_count": len(selected),
        "coverage": coverage,
        "behaviors": behaviors,
    }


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


def _worst_status(*statuses: str) -> str:
    for candidate in STATUS_PRECEDENCE:
        if candidate in statuses:
            return candidate
    return "UNVERIFIED"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--split", required=True, choices=sorted(SPLITS))
    parser.add_argument("--thresholds", default="0.45", help="comma-separated; only one allowed for final_test")
    parser.add_argument("--iou", type=float, default=0.5)
    parser.add_argument("--report", type=Path, default=Path("reports/golden-cctv-evaluation.json"))
    parser.add_argument("--errors", type=Path, default=Path("reports/golden-cctv-errors.jsonl"))
    parser.add_argument(
        "--model",
        type=Path,
        default=None,
        help="the model artefact these metrics belong to. Hashed into the report; "
             "without it the run cannot be attributed and is reported UNVERIFIED.",
    )
    parser.add_argument(
        "--training-corpus",
        type=Path,
        action="append",
        default=None,
        help="image roots the scored model was trained on; defaults to %s" % ", ".join(str(p) for p in DEFAULT_TRAINING_CORPORA),
    )
    parser.add_argument(
        "--training-manifest",
        type=Path,
        default=None,
        help="JSON listing video_ids / session_ids / near_duplicate_groups used in training, "
             "so recording-level leakage is caught even when no single frame matches.",
    )
    parser.add_argument(
        "--allow-training-overlap",
        action="store_true",
        help="compute metrics anyway when evaluation images appear in the training corpus. "
             "The status stays LEAKED and the run stays unpromotable; the numbers are diagnostic only.",
    )
    args = parser.parse_args()

    blockers: list[str] = []
    statuses: list[str] = []

    try:
        records = load_jsonl(args.manifest)
    except ValueError as error:
        return _write_report(args, {
            "status": "UNVERIFIED",
            "split": args.split,
            "reason": f"manifest rejected: {error}",
        }, [], leakage=None)

    thresholds = [float(value) for value in args.thresholds.split(",")]
    in_split = [record for record in records if record["split"] == args.split]

    try:
        result = evaluate_golden(records, args.split, thresholds, args.iou)
    except ValueError as error:
        # A configuration the protocol forbids (a sweep on final_test) is still
        # worth a durable record saying so.
        return _write_report(args, {
            "status": "UNVERIFIED",
            "split": args.split,
            "reason": f"evaluation configuration rejected: {error}",
        }, [], leakage=None)
    statuses.append(result["status"])
    if result["status"] != "BENCHMARKED":
        blockers.append(result.get("reason", "split not measurable"))

    # --- Which artefact do these numbers belong to? --------------------------
    if args.model is None or not args.model.is_file():
        statuses.append("UNVERIFIED")
        blockers.append(
            "model artefact not identified (--model missing or not a file); metrics cannot be attributed"
        )
        result["model"] = {"path": str(args.model) if args.model else None, "sha256": None}
    else:
        result["model"] = {"path": str(args.model), "sha256": _sha256(args.model)}

    # --- Was inference recorded at all? --------------------------------------
    unrecorded = [record["sample_id"] for record in in_split if "prediction_status" not in record]
    if unrecorded:
        statuses.append("UNVERIFIED")
        blockers.append(
            f"{len(unrecorded)} of {len(in_split)} records do not record prediction_status, so an empty "
            "prediction cannot be told apart from inference that never ran"
        )
    result["unrecorded_prediction_status_sample_ids"] = unrecorded

    # --- Leakage -------------------------------------------------------------
    corpora = args.training_corpus if args.training_corpus is not None else list(DEFAULT_TRAINING_CORPORA)
    training_groups = load_training_manifest(args.training_manifest)
    leakage = find_training_overlap(in_split, corpora, training_groups)
    result["training_leakage"] = leakage

    if leakage["missing_corpus_roots"]:
        statuses.append("UNVERIFIED")
        blockers.append(
            "training corpus root(s) not present on this machine "
            f"({', '.join(leakage['missing_corpus_roots'])}); leakage was not checked, which is not the same "
            "as finding none"
        )
    if leakage["corpus_size"] and not leakage["near_duplicate_check_available"]:
        statuses.append("UNVERIFIED")
        blockers.append("near-duplicate checking unavailable (no corpus image could be decoded)")
    if leakage["undecodable_sample_ids"]:
        statuses.append("UNVERIFIED")
        blockers.append(
            f"{len(leakage['undecodable_sample_ids'])} scored sample(s) could not be decoded for "
            "near-duplicate comparison"
        )
    if leakage["unreadable_sample_ids"]:
        statuses.append("DATA_GAP")
        blockers.append(
            f"{len(leakage['unreadable_sample_ids'])} of {leakage['checked']} scored sample(s) have no media on "
            "disk, so they were neither verified clean nor scorable"
        )
    contamination = leakage["overlap_count"] + leakage["near_duplicate_count"] + leakage["group_overlap_count"]
    if contamination:
        statuses.append("LEAKED")
        blockers.append(
            f"{leakage['overlap_count']} byte-identical, {leakage['near_duplicate_count']} near-duplicate and "
            f"{leakage['group_overlap_count']} recording-level overlap(s) with the training corpus; the metrics "
            "measure recall of memorised data, not generalisation"
        )

    status = _worst_status(*statuses)
    result["status"] = status
    result["promotable"] = status == "BENCHMARKED"
    # Anything other than a clean benchmark is diagnostic: useful for finding out
    # what went wrong, never usable as an accuracy claim.
    result["metrics_are_diagnostic_only"] = status != "BENCHMARKED"
    result["allow_training_overlap"] = bool(args.allow_training_overlap)
    result["blockers"] = blockers
    if blockers:
        result["reason"] = "; ".join(blockers)

    mined = mine_errors(
        [record for record in in_split if record.get("prediction_status", "ran") == "ran"],
        thresholds[0],
        args.iou,
    )
    return _write_report(args, result, mined, leakage)


def _write_report(args, result: dict, mined: list[dict], leakage: dict | None) -> int:
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(result, ensure_ascii=False, indent=2, default=sorted) + "\n", encoding="utf-8")
    args.errors.parent.mkdir(parents=True, exist_ok=True)
    with args.errors.open("w", encoding="utf-8") as output:
        for item in mined:
            output.write(json.dumps(item, ensure_ascii=False, sort_keys=True) + "\n")
    print(json.dumps({
        "status": result["status"],
        "promotable": result.get("promotable", False),
        "report": str(args.report),
        "errors": str(args.errors),
        "error_count": len(mined),
        "training_overlap": (leakage or {}).get("overlap_count", 0),
        "near_duplicate": (leakage or {}).get("near_duplicate_count", 0),
        "reason": result.get("reason", ""),
    }, ensure_ascii=False))
    return 0 if result["status"] == "BENCHMARKED" else 2


if __name__ == "__main__":
    raise SystemExit(main())

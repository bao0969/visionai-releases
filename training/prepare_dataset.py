#!/usr/bin/env python
"""Validate, deduplicate, and create leakage-safe dataset splits."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any


class MetadataValidationError(ValueError):
    """Raised when dataset metadata does not satisfy the project contract."""


def _require_text(value: Any, field: str, sample_id: str) -> None:
    if not isinstance(value, str) or not value.strip():
        raise MetadataValidationError(f"sample {sample_id}: {field} must be non-empty text")


def _valid_timestamp(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def validate_metadata(document: Any) -> list[dict[str, Any]]:
    """Validate metadata and return approved samples.

    Validation deliberately uses stdlib so dataset preparation has no mandatory
    third-party dependency. datasets/metadata.schema.json is the portable schema.
    """
    if not isinstance(document, dict) or document.get("schema_version") != "1.0":
        raise MetadataValidationError("schema_version must be '1.0'")
    samples = document.get("samples")
    if not isinstance(samples, list):
        raise MetadataValidationError("samples must be an array")
    seen: set[str] = set()
    required = ("id", "media_path", "session_id", "video_id", "captured_at", "time_window")
    for index, item in enumerate(samples):
        if not isinstance(item, dict):
            raise MetadataValidationError(f"sample {index}: must be an object")
        sample_id = str(item.get("id", index))
        for field in required:
            _require_text(item.get(field), field, sample_id)
        if item["id"] in seen:
            raise MetadataValidationError(f"sample {sample_id}: duplicate id")
        seen.add(item["id"])
        if not _valid_timestamp(item["captured_at"]):
            raise MetadataValidationError(f"sample {sample_id}: captured_at must be ISO-8601")
        review = item.get("review")
        if not isinstance(review, dict) or review.get("status") != "approved":
            raise MetadataValidationError(f"sample {sample_id}: review status must be approved")
        _require_text(review.get("reviewer"), "review.reviewer", sample_id)
        if not _valid_timestamp(review.get("reviewed_at")):
            raise MetadataValidationError(f"sample {sample_id}: review.reviewed_at must be ISO-8601")
        labels = item.get("labels")
        if not isinstance(labels, list):
            raise MetadataValidationError(f"sample {sample_id}: labels must be an array")
        for label in labels:
            if not isinstance(label, dict) or not isinstance(label.get("class"), str):
                raise MetadataValidationError(f"sample {sample_id}: invalid label")
            bbox = label.get("bbox")
            if bbox is not None:
                if (not isinstance(bbox, list) or len(bbox) != 4 or
                        any(not isinstance(v, (int, float)) or isinstance(v, bool) for v in bbox)):
                    raise MetadataValidationError(f"sample {sample_id}: bbox must contain four numbers")
                x1, y1, x2, y2 = bbox
                if not (0 <= x1 < x2 <= 1 and 0 <= y1 < y2 <= 1):
                    raise MetadataValidationError(f"sample {sample_id}: bbox must be normalized [x1,y1,x2,y2]")
    return samples


def _file_digest(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _perceptual_hash(path: Path) -> int | None:
    try:
        from PIL import Image  # type: ignore
    except ImportError:
        return None
    try:
        with Image.open(path) as image:
            pixels = list(image.convert("L").resize((8, 8)).getdata())
    except (OSError, ValueError):
        return None
    mean = sum(pixels) / len(pixels)
    return sum((pixel >= mean) << index for index, pixel in enumerate(pixels))


def deduplicate_samples(samples: list[dict[str, Any]], source_root: Path,
                        perceptual_distance: int = 4) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    """Remove exact duplicates and, when Pillow is installed, near-image duplicates."""
    unique: list[dict[str, Any]] = []
    duplicates: list[dict[str, str]] = []
    exact: dict[str, dict[str, Any]] = {}
    visual: list[tuple[int, dict[str, Any]]] = []
    for item in samples:
        path = (source_root / item["media_path"]).resolve()
        if not path.is_file():
            raise MetadataValidationError(f"sample {item['id']}: media file not found: {path}")
        digest = _file_digest(path)
        if digest in exact:
            duplicates.append({"duplicate_id": item["id"], "kept_id": exact[digest]["id"], "reason": "exact"})
            continue
        phash = _perceptual_hash(path)
        near = next((kept for known, kept in visual if (known ^ phash).bit_count() <= perceptual_distance), None) if phash is not None else None
        if near is not None:
            duplicates.append({"duplicate_id": item["id"], "kept_id": near["id"], "reason": "perceptual"})
            continue
        exact[digest] = item
        if phash is not None:
            visual.append((phash, item))
        unique.append(item)
    return unique, duplicates


def split_samples(samples: list[dict[str, Any]], group_by: str = "session", seed: str = "visionai-v1",
                  ratios: tuple[float, float, float] = (0.7, 0.15, 0.15)) -> dict[str, list[dict[str, Any]]]:
    """Deterministically allocate whole leakage groups to train/val/test."""
    fields = {"session": "session_id", "video": "video_id", "time-window": "time_window"}
    if group_by not in fields:
        raise ValueError(f"unsupported group_by: {group_by}")
    if len(ratios) != 3 or any(value < 0 for value in ratios) or abs(sum(ratios) - 1.0) > 1e-9:
        raise ValueError("split ratios must be three non-negative values summing to 1")
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for item in samples:
        groups[item[fields[group_by]]].append(item)
    ordered = sorted(groups.items(), key=lambda pair: hashlib.sha256(f"{seed}:{pair[0]}".encode()).hexdigest())
    result = {"train": [], "val": [], "test": []}
    total = len(samples)
    targets = dict(zip(result, (total * ratio for ratio in ratios), strict=True))
    for _, items in ordered:
        split = min(result, key=lambda name: (len(result[name]) - targets[name]) / max(targets[name], 1.0))
        result[split].extend(items)
    return result


def _materialize(source: Path, destination: Path, mode: str) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if mode == "copy":
        shutil.copy2(source, destination)
    else:
        try:
            os.link(source, destination)
        except OSError:
            shutil.copy2(source, destination)


def prepare(metadata_path: Path, source_root: Path, output: Path, group_by: str,
            mode: str, seed: str, perceptual_distance: int) -> dict[str, Any]:
    document = json.loads(metadata_path.read_text(encoding="utf-8"))
    samples = validate_metadata(document)
    unique, duplicates = deduplicate_samples(samples, source_root, perceptual_distance)
    splits = split_samples(unique, group_by, seed)
    output.mkdir(parents=True, exist_ok=True)
    assignments: list[dict[str, Any]] = []
    for split, items in splits.items():
        media_dir = output / split / "media"
        media_dir.mkdir(parents=True, exist_ok=True)
        for item in items:
            source = (source_root / item["media_path"]).resolve()
            destination = media_dir / f"{item['id']}{source.suffix}"
            _materialize(source, destination, mode)
            assignments.append({"id": item["id"], "split": split, "media_path": destination.relative_to(output).as_posix()})
        (output / split / "metadata.json").write_text(
            json.dumps({"schema_version": "1.0", "samples": items}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    manifest = {
        "schema_version": "1.0", "group_by": group_by, "seed": seed, "mode": mode,
        "counts": {**{name: len(items) for name, items in splits.items()}, "duplicates": len(duplicates), "total": len(unique)},
        "assignments": assignments, "duplicates": duplicates,
    }
    (output / "split_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--metadata", required=True, type=Path)
    parser.add_argument("--source-root", type=Path, help="Defaults to the metadata file directory")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--group-by", choices=("session", "video", "time-window"), default="session")
    parser.add_argument("--mode", choices=("copy", "link"), default="copy", help="link uses hard links and falls back to copy")
    parser.add_argument("--seed", default="visionai-v1")
    parser.add_argument("--perceptual-distance", type=int, default=4)
    args = parser.parse_args(argv)
    try:
        manifest = prepare(args.metadata, args.source_root or args.metadata.parent, args.output,
                           args.group_by, args.mode, args.seed, args.perceptual_distance)
    except (MetadataValidationError, json.JSONDecodeError, OSError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    print(json.dumps(manifest["counts"], sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

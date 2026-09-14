#!/usr/bin/env python
"""Prepare the MIT-licensed UT-Interaction subset from SPHAR for temporal training.

Only filenames shaped like ``utint_<clip>_<group>_(punch|push).mp4`` are
accepted. Punch is mapped to VisionAI ``punching`` and push is a hard negative.
The second numeric token is treated conservatively as a grouping key so related
clips never cross train/val/test boundaries.
"""
from __future__ import annotations

import argparse
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

PATTERN = re.compile(r"^utint_(\d+)_(\d+)_(punch|push)\.mp4$", re.I)
LABELS = {"punch": "punching", "push": "hard-negatives"}
SPLITS = ("train", "val", "test")


def parse_clip(path: Path) -> dict | None:
    match = PATTERN.match(path.name)
    if not match:
        return None
    clip_no, group_no, action = match.groups()
    action = action.lower()
    return {
        "sample_id": path.stem,
        "video_id": path.stem,
        "person_id": f"utint-group-{int(group_no):02d}",
        "session_id": f"utint-group-{int(group_no):02d}",
        "group_id": int(group_no),
        "clip_no": int(clip_no),
        "source": "UT-Interaction via SPHAR",
        "source_label": action,
        "visionai_label": LABELS[action],
        "media_path": str(path.resolve()),
        "license": "MIT (per SPHAR source table)",
    }


def assign_group_splits(records: list[dict]) -> dict[int, str]:
    groups = sorted({int(r["group_id"]) for r in records})
    if len(groups) < 5:
        raise ValueError(f"need at least 5 independent groups, found {len(groups)}")
    n = len(groups)
    n_train = max(1, round(n * 0.6))
    n_val = max(1, round(n * 0.2))
    if n_train + n_val >= n:
        n_train = n - 2
        n_val = 1
    mapping: dict[int, str] = {}
    for i, group in enumerate(groups):
        if i < n_train:
            mapping[group] = "train"
        elif i < n_train + n_val:
            mapping[group] = "val"
        else:
            mapping[group] = "test"
    return mapping


def validate(records: list[dict], group_splits: dict[int, str]) -> None:
    group_seen: dict[int, set[str]] = defaultdict(set)
    classes_by_split: dict[str, set[str]] = defaultdict(set)
    for rec in records:
        split = group_splits[int(rec["group_id"])]
        group_seen[int(rec["group_id"])].add(split)
        classes_by_split[split].add(rec["visionai_label"])
    leaked = [g for g, splits in group_seen.items() if len(splits) != 1]
    if leaked:
        raise ValueError(f"group leakage detected: {leaked}")
    expected = set(LABELS.values())
    for split in SPLITS:
        missing = expected - classes_by_split[split]
        if missing:
            raise ValueError(f"{split} is missing classes: {sorted(missing)}")


def prepare(input_root: Path, metadata_out: Path, split_root: Path) -> dict:
    records = []
    for path in sorted(input_root.rglob("*.mp4")):
        rec = parse_clip(path)
        if rec:
            records.append(rec)
    if not records:
        raise ValueError(f"no UT-Interaction punch/push clips found under {input_root}")

    group_splits = assign_group_splits(records)
    validate(records, group_splits)
    metadata_out.parent.mkdir(parents=True, exist_ok=True)
    split_root.mkdir(parents=True, exist_ok=True)

    with metadata_out.open("w", encoding="utf-8") as handle:
        for rec in records:
            out = dict(rec)
            out["split"] = group_splits[int(rec["group_id"])]
            handle.write(json.dumps(out, ensure_ascii=False) + "\n")

    counts: dict[str, Counter] = {s: Counter() for s in SPLITS}
    samples_by_split: dict[str, list[dict]] = {s: [] for s in SPLITS}
    for rec in records:
        split = group_splits[int(rec["group_id"])]
        counts[split][rec["visionai_label"]] += 1
        samples_by_split[split].append(rec)

    for split in SPLITS:
        target = split_root / split
        target.mkdir(parents=True, exist_ok=True)
        (target / "metadata.json").write_text(
            json.dumps({"samples": samples_by_split[split]}, indent=2), encoding="utf-8"
        )

    manifest = {
        "schema_version": 1,
        "status": "CANDIDATE_RESEARCH_ONLY",
        "source": "UT-Interaction via SPHAR",
        "license": "MIT (per SPHAR source table)",
        "grouping": "second numeric token in utint_<clip>_<group>_<action>; groups never cross splits",
        "teacher_used_as_ground_truth": False,
        "target_camera_validation": False,
        "group_splits": {str(k): v for k, v in sorted(group_splits.items())},
        "counts": {s: dict(counts[s]) for s in SPLITS},
    }
    manifest_path = split_root / "split_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return {"records": len(records), "groups": len(group_splits), "counts": manifest["counts"], "manifest": str(manifest_path)}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-root", required=True, type=Path)
    parser.add_argument("--metadata-out", required=True, type=Path)
    parser.add_argument("--split-root", required=True, type=Path)
    args = parser.parse_args()
    result = prepare(args.input_root, args.metadata_out, args.split_root)
    print(json.dumps({"status": "PREPARED", **result}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

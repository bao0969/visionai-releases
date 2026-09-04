#!/usr/bin/env python
"""Validate split leakage and assign final splits for reviewed golden-set records.

This ensures no video_id, session_id, or near_duplicate_group appears in multiple splits.
If conflicts exist, it exits with an error.

Usage:
    python training/assign_splits.py \
        --manifest datasets/golden-cctv/manifest-with-predictions.jsonl \
        --out datasets/golden-cctv/manifest-final.jsonl \
        --policy session \
        --development-ratio 0.5 --validation-ratio 0.25 --final-test-ratio 0.25

Split policies:
- session: assign entire recording sessions to one split
- video: assign entire videos to one split
- near_duplicate_group: assign near-duplicate groups to one split
"""
from __future__ import annotations

import argparse
import json
import random
from collections import defaultdict
from pathlib import Path
from typing import Optional

SPLITS = ["development", "validation", "final_test"]


def _load_manifest(path: Path) -> list[dict]:
    records = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        records.append(json.loads(line))
    return records


def _save_manifest(path: Path, records: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for record in records:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")


def _validate_leakage(records: list[dict], policy: str = "session") -> None:
    """Ensure no leakage keys appear in multiple splits.
    
    By default checks all three keys. Use policy to check only the relevant key.
    """
    keys_to_check = {
        "session": ["session_id", "video_id", "near_duplicate_group"],
        "video": ["video_id", "near_duplicate_group"],
        "near_duplicate_group": ["near_duplicate_group"],
    }.get(policy, ["session_id", "video_id", "near_duplicate_group"])
    
    split_by_key: dict[str, dict[str, set[str]]] = {
        key: defaultdict(set) for key in keys_to_check
    }
    for record in records:
        split = record.get("split")
        if not split or split not in SPLITS:
            raise ValueError(f"Record {record.get('sample_id')} has invalid split: {split}")
        for key in keys_to_check:
            split_by_key[key][record[key]].add(split)

    for key, groups in split_by_key.items():
        for group, splits in groups.items():
            if len(splits) > 1:
                raise ValueError(f"LEAKAGE: {key}={group!r} appears in multiple splits: {sorted(splits)}")


def _assign_splits_session(records: list[dict], ratios: dict[str, float], seed: int = 42) -> list[dict]:
    """Assign splits by session_id."""
    random.seed(seed)
    sessions = list({r["session_id"] for r in records})
    random.shuffle(sessions)

    dev_count = int(len(sessions) * ratios["development"])
    val_count = int(len(sessions) * ratios["validation"])
    # final_test gets the rest

    session_split = {}
    for i, session in enumerate(sessions):
        if i < dev_count:
            session_split[session] = "development"
        elif i < dev_count + val_count:
            session_split[session] = "validation"
        else:
            session_split[session] = "final_test"

    for record in records:
        record["split"] = session_split[record["session_id"]]
    return records


def _assign_splits_video(records: list[dict], ratios: dict[str, float], seed: int = 42) -> list[dict]:
    """Assign splits by video_id."""
    random.seed(seed)
    videos = list({r["video_id"] for r in records})
    random.shuffle(videos)

    dev_count = int(len(videos) * ratios["development"])
    val_count = int(len(videos) * ratios["validation"])

    video_split = {}
    for i, video in enumerate(videos):
        if i < dev_count:
            video_split[video] = "development"
        elif i < dev_count + val_count:
            video_split[video] = "validation"
        else:
            video_split[video] = "final_test"

    for record in records:
        record["split"] = video_split[record["video_id"]]
    return records


def _assign_splits_near_duplicate(records: list[dict], ratios: dict[str, float], seed: int = 42) -> list[dict]:
    """Assign splits by near_duplicate_group."""
    random.seed(seed)
    groups = list({r["near_duplicate_group"] for r in records})
    random.shuffle(groups)

    dev_count = int(len(groups) * ratios["development"])
    val_count = int(len(groups) * ratios["validation"])

    group_split = {}
    for i, group in enumerate(groups):
        if i < dev_count:
            group_split[group] = "development"
        elif i < dev_count + val_count:
            group_split[group] = "validation"
        else:
            group_split[group] = "final_test"

    for record in records:
        record["split"] = group_split[record["near_duplicate_group"]]
    return records


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--policy", choices=["session", "video", "near_duplicate_group"], default="session")
    parser.add_argument("--development-ratio", type=float, default=0.5)
    parser.add_argument("--validation-ratio", type=float, default=0.25)
    parser.add_argument("--final-test-ratio", type=float, default=0.25)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--skip-validation", action="store_true", help="Skip leakage check (not recommended)")
    args = parser.parse_args()

    ratios = {
        "development": args.development_ratio,
        "validation": args.validation_ratio,
        "final_test": args.final_test_ratio,
    }
    total = sum(ratios.values())
    if abs(total - 1.0) > 1e-9:
        raise SystemExit(f"Split ratios must sum to 1.0, got {total}")

    records = _load_manifest(args.manifest)
    if not records:
        raise SystemExit("No records to process")

    # Validate existing splits if present
    if not args.skip_validation:
        try:
            _validate_leakage(records)
            print("Existing splits pass leakage validation")
        except ValueError as exc:
            print(f"Leakage detected in input: {exc}")
            print("Re-assigning splits...")

    # Re-assign splits
    if args.policy == "session":
        records = _assign_splits_session(records, ratios, args.seed)
    elif args.policy == "video":
        records = _assign_splits_video(records, ratios, args.seed)
    else:
        records = _assign_splits_near_duplicate(records, ratios, args.seed)

    # Final validation
    _validate_leakage(records, args.policy)
    print("Leakage validation passed")

    # Count per split
    split_counts = defaultdict(int)
    for record in records:
        split_counts[record["split"]] += 1
    print(f"Split distribution: {dict(split_counts)}")

    _save_manifest(args.out, records)
    print(f"Written {len(records)} records to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
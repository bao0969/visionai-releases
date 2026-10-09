"""Leakage-safe subject/session-disjoint split for external action-recognition
datasets (video-level, not the camera-real reviewed-image pipeline in
prepare_dataset.py). Groups by person_id (falls back to session_id) so the
same subject never appears in more than one split. Exact SHA-256 dedupe
across the merged pool before splitting.

Usage:
    python training/split_external.py --in datasets/metadata/kth.normalized.jsonl \
        --out-dir datasets/prepared --seed visionai-v1
"""
from __future__ import annotations

import argparse
import hashlib
import json
from collections import defaultdict
from pathlib import Path


def load_records(paths: list[Path]) -> list[dict]:
    records = []
    for p in paths:
        for line in p.read_text(encoding="utf-8").splitlines():
            if line.strip():
                records.append(json.loads(line))
    return records


def dedupe(records: list[dict]) -> tuple[list[dict], list[dict]]:
    seen: dict[str, dict] = {}
    duplicates = []
    unique = []
    for r in records:
        checksum = r.get("checksum")
        if not checksum:
            unique.append(r)
            continue
        if checksum in seen:
            duplicates.append({"duplicate_id": r["sample_id"], "kept_id": seen[checksum]["sample_id"], "reason": "exact_sha256"})
            continue
        seen[checksum] = r
        unique.append(r)
    return unique, duplicates


def split(records: list[dict], seed: str, ratios=(0.7, 0.15, 0.15)) -> dict[str, list[dict]]:
    groups: dict[str, list[dict]] = defaultdict(list)
    for r in records:
        key = r.get("person_id") or r.get("session_id") or r["sample_id"]
        groups[key].append(r)
    ordered = sorted(groups.items(), key=lambda kv: hashlib.sha256(f"{seed}:{kv[0]}".encode()).hexdigest())
    result = {"train": [], "val": [], "test": []}
    total = len(records)
    targets = dict(zip(result, (total * r for r in ratios), strict=True))
    for _, items in ordered:
        name = min(result, key=lambda n: (len(result[n]) - targets[n]) / max(targets[n], 1.0))
        result[name].extend(items)
    return result


def leakage_check(splits: dict[str, list[dict]]) -> list[str]:
    problems = []
    person_to_splits: dict[str, set[str]] = defaultdict(set)
    for name, items in splits.items():
        for r in items:
            key = r.get("person_id") or r.get("session_id") or r["sample_id"]
            person_to_splits[key].add(name)
    for key, names in person_to_splits.items():
        if len(names) > 1:
            problems.append(f"subject/group '{key}' appears in multiple splits: {sorted(names)}")
    return problems


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--in", dest="inputs", nargs="+", required=True, type=Path)
    parser.add_argument("--out-dir", required=True, type=Path)
    parser.add_argument("--seed", default="visionai-v1")
    args = parser.parse_args()

    records = load_records(args.inputs)
    unique, duplicates = dedupe(records)
    splits = split(unique, args.seed)
    problems = leakage_check(splits)

    args.out_dir.mkdir(parents=True, exist_ok=True)
    for name, items in splits.items():
        (args.out_dir / name).mkdir(parents=True, exist_ok=True)
        (args.out_dir / name / "metadata.json").write_text(
            json.dumps({"schema_version": "1.0", "samples": items}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    manifest = {
        "seed": args.seed,
        "total_input": len(records),
        "duplicates_removed": len(duplicates),
        "total_unique": len(unique),
        "counts": {k: len(v) for k, v in splits.items()},
        "leakage_check": "PASSED" if not problems else "FAILED",
        "leakage_problems": problems,
        "duplicates": duplicates,
    }
    (args.out_dir / "split_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in manifest.items() if k != "duplicates"}, indent=2))


if __name__ == "__main__":
    main()

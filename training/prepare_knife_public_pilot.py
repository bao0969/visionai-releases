"""Build a bounded public-data pilot while keeping old val/test images protected.

Uses reviewed public source metadata, not camera captures or pseudo labels.
This is a compute/generalization experiment, never a production promotion gate.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
from collections import Counter, defaultdict
from pathlib import Path

PUBLIC_SOURCES = {"coco-2017", "od-weapon-sohas", "od-weapon-knife-detection",
                  "open-images-v7", "open-images-v7-train"}
SEED = "visionai-public-knife-pilot-20261012"
# Visually inspected public training images. Exclude only training;
# never remove a difficult holdout in response to a model's predictions.
TRAIN_ANNOTATION_QUARANTINE = {
    "21167828e12d5f2b98e0a4bdac0200088e7319a675a6c8b823459f3884e21b4d":
        "Open Images test/69a9aabce57dbb6d: boxes enclose forks, not knives",
    "02b91b50cefe89fff93e98ae325f8c562ff813d506e8d16daaa3d960d081e827":
        "Sohas knife_296.jpg: three visible knives, only one blade annotated; training-only exclusion",
}


def ranked(row: dict) -> str:
    return hashlib.sha256((SEED + row["sha256"]).encode()).hexdigest()


def audit_records(records: list[dict]) -> None:
    hashes, groups = defaultdict(set), defaultdict(set)
    for row in records:
        if row["split"] not in {"train", "val", "test"}:
            raise ValueError("unknown source split")
        hashes[row["sha256"]].add(row["split"])
        groups[row["group"]].add(row["split"])
    if any(len(x) != 1 for x in hashes.values()) or any(len(x) != 1 for x in groups.values()):
        raise ValueError("source manifest leaks image hashes or groups across splits")


def balanced_rows(records: list[dict], split: str, per_class: int, protected: list[dict], max_per_group: int = 4) -> list[dict]:
    """Round-robin source/kind strata; limit repeated frames from one group.

    All original validation/test hashes/groups remain off limits for training,
    including rows not selected into this small pilot's validation split.
    """
    protected_hashes = {r["sha256"] for r in protected}
    protected_groups = {r["group"] for r in protected}
    protected_dhashes = [int(r["dhash"], 16) for r in protected]
    pools = defaultdict(list)
    for row in sorted(records, key=ranked):
        if row["split"] != split or row["source"] not in PUBLIC_SOURCES:
            continue
        if split == "train":
            if row["sha256"] in TRAIN_ANNOTATION_QUARANTINE:
                continue
            if row["sha256"] in protected_hashes or row["group"] in protected_groups:
                continue
            value = int(row["dhash"], 16)
            if any((value ^ other).bit_count() <= 2 for other in protected_dhashes):
                continue
        pools[(bool(row["boxes"]), row["source"], row["kind"])].append(row)
    result, seen, group_counts = [], set(), Counter()
    counts = Counter()
    for positive in (True, False):
        keys = sorted(k for k in pools if k[0] == positive)
        while counts[positive] < per_class:
            progress = False
            for key in keys:
                pool = pools[key]
                while pool:
                    row = pool.pop(0)
                    if row["sha256"] in seen or group_counts[row["group"]] >= max_per_group:
                        continue
                    result.append(row)
                    seen.add(row["sha256"])
                    group_counts[row["group"]] += 1
                    counts[positive] += 1
                    progress = True
                    break
                if counts[positive] >= per_class:
                    break
            if not progress:
                break
    if min(counts[True], counts[False]) < min(16, per_class):
        raise ValueError("not enough independent positive/negative samples")
    return result


def source_path(root: Path, relative: str) -> Path:
    result = (root / relative).resolve()
    if not result.is_relative_to(root.resolve()) or not result.is_file():
        raise ValueError("source path is missing or outside dataset root")
    return result


def validate_labels(text: str, expected_boxes: int) -> None:
    rows = [x.split() for x in text.splitlines() if x.strip()]
    if len(rows) != expected_boxes:
        raise ValueError("manifest and actual label count disagree")
    for row in rows:
        if len(row) != 5 or row[0] != "0":
            raise ValueError("only reviewed single-class knife boxes are accepted")
        x, y, w, h = map(float, row[1:])
        if not (0 <= x <= 1 and 0 <= y <= 1 and 0 < w <= 1 and 0 < h <= 1):
            raise ValueError("invalid normalized box")
        if x - w / 2 < -1e-5 or x + w / 2 > 1.00001 or y - h / 2 < -1e-5 or y + h / 2 > 1.00001:
            raise ValueError("box extends beyond image")


def prepare(source: Path, output: Path, train_per_class: int = 450, val_per_class: int = 120, max_train_per_group: int = 4) -> dict:
    if output.exists():
        raise ValueError("output exists; preserve previous datasets and choose a new path")
    manifest = json.loads((source / "split_manifest.json").read_text(encoding="utf-8"))
    records = manifest["records"]
    audit_records(records)
    protected = [r for r in records if r["split"] in ("val", "test")]
    train = balanced_rows(records, "train", train_per_class, protected, max_train_per_group)
    val = balanced_rows(records, "val", val_per_class, [])
    selected = train + val
    # Validate all inputs before producing output files.
    for row in selected:
        image = source_path(source, row["image"])
        if hashlib.sha256(image.read_bytes()).hexdigest() != row["sha256"]:
            raise ValueError("source image changed since manifest audit")
        validate_labels(source_path(source, row["label"]).read_text(), row["boxes"])
    output.mkdir(parents=True)
    for row in selected:
        for key in ("image", "label"):
            target = output / row[key]
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source / row[key], target)
    summary = {split: {"images": len(rows), "positive_images": sum(bool(r["boxes"]) for r in rows),
                       "by_source": dict(Counter(r["source"] for r in rows))}
               for split, rows in (("train", train), ("val", val))}
    result = {"schema_version": "1.0", "seed": SEED, "classes": ["knife"], "records": selected,
              "licenses": {k: v for k, v in manifest["licenses"].items() if k in PUBLIC_SOURCES},
              "summary": summary, "protected_original_val_test_images": len(protected),
              "private_camera_images_used": 0, "synthetic_images_used": 0,
              "near_copy_exclusion_dhash_distance": 2, "scope": "bounded pilot; not a deployment benchmark"}
    result["max_train_samples_per_source_group"] = max_train_per_group
    result["training_annotation_quarantine"] = TRAIN_ANNOTATION_QUARANTINE
    (output / "split_manifest.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    (output / "data.yaml").write_text(f"path: {output.resolve().as_posix()}\ntrain: images/train\nval: images/val\nnames:\n  0: knife\n", encoding="utf-8")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--train-per-class", type=int, default=450)
    parser.add_argument("--val-per-class", type=int, default=120)
    parser.add_argument("--max-train-per-group", type=int, default=4)
    args = parser.parse_args()
    if not 16 <= args.train_per_class <= 2000 or not 16 <= args.val_per_class <= 1000:
        parser.error("pilot limits: train 16..2000 and val 16..1000 per class")
    if not 1 <= args.max_train_per_group <= 32:
        parser.error("max-train-per-group must be 1..32")
    try:
        result = prepare(args.source, args.out, args.train_per_class, args.val_per_class, args.max_train_per_group)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    print(json.dumps({k: v for k, v in result.items() if k not in {"records", "licenses"}}))


if __name__ == "__main__":
    main()

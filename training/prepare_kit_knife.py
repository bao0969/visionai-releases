"""Prepare a scientific-only KIT Bimanual knife corpus, split by recording day.

Read publisher human bounding boxes, never model predictions. The source images
are restricted to scientific use; this corpus does not authorize production
promotion. See https://bimanual-actions.humanoids.kit.edu/terms-of-use.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from training.prepare_knife_public_pilot import validate_labels
from training.prepare_knife_v2_dataset import difference_hash

SOURCE = "kit-bimanual"
PUBLISHER = "https://bimanual-actions.humanoids.kit.edu/original_dataset"
TERMS = "https://bimanual-actions.humanoids.kit.edu/terms-of-use"
ARCHIVE_SHA256 = "a5e4f2f6918edfbbda7c30e1c719678223fc5c83c3938344cc4f15ea95cc379f"
# Locked before running any model on this source. All takes on a recording day
# stay together; different takes of one task cannot leak across these splits.
DAY_SPLITS = {"10-15-2018": "train", "11-08-2018": "train",
              "11-12-2018": "val", "11-16-2018": "test"}
FRAME_NAME = re.compile(r"^(recording|snapshot)_(\d{2}-\d{2}-\d{4})_(.+)_(rgb_frame|left)_(\d+)$")


def recording_identity(stem: str) -> tuple[str, str, str]:
    match = FRAME_NAME.fullmatch(stem)
    if match is None or match[2] not in DAY_SPLITS:
        raise ValueError(f"unrecognized publisher recording/date: {stem}")
    return match[2], f"{match[1]}_{match[2]}_{match[3]}", DAY_SPLITS[match[2]]


def knife_labels(text: str, names: list[str]) -> tuple[list[str], list[str]]:
    if names.count("knife") != 1:
        raise ValueError("publisher class map must contain exactly one knife class")
    knife_id = names.index("knife")
    knives, others = [], []
    for line in text.splitlines():
        parts = line.split()
        if not parts:
            continue
        if len(parts) != 5 or not parts[0].isdigit() or int(parts[0]) >= len(names):
            raise ValueError("invalid publisher class/box row")
        remapped = "0 " + " ".join(parts[1:])
        validate_labels(remapped, 1)
        if int(parts[0]) == knife_id:
            knives.append(remapped)
        else:
            others.append(names[int(parts[0])])
    return knives, sorted(set(others))


def prepare(source: Path, output: Path, workers: int = 2) -> dict:
    source, output = source.resolve(), output.resolve()
    if output.exists():
        raise ValueError("preserve existing corpus; choose another output directory")
    if output.is_relative_to(source):
        raise ValueError("output must not modify the extracted publisher source")
    names_path = source / "object_class_names.txt"
    names = names_path.read_text(encoding="utf-8").splitlines()
    if names.count("knife") != 1:
        raise ValueError("publisher class map must contain exactly one knife class")
    images = sorted(p for p in (source / "images").iterdir() if p.suffix.lower() in {".jpg", ".jpeg", ".png"})
    if not images:
        raise ValueError("no publisher images supplied")

    def read(image: Path) -> dict:
        day, recording, split = recording_identity(image.stem)
        label = source / "labels" / f"{image.stem}.txt"
        label_bytes = label.read_bytes()  # missing annotation is never a negative
        knives, others = knife_labels(label_bytes.decode("utf-8"), names)
        dhash = difference_hash(image)
        if dhash is None:
            raise ValueError(f"cannot decode publisher image: {image.name}")
        return {"source": SOURCE, "source_name": image.name, "kind": "lab", "split": split,
                "group": f"kit-recording-day:{day}", "recording_id": recording,
                "sha256": hashlib.sha256(image.read_bytes()).hexdigest(), "dhash": dhash,
                "publisher_label_sha256": hashlib.sha256(label_bytes).hexdigest(),
                "boxes": len(knives), "negative_objects": others if not knives else [],
                "image": f"images/{split}/{image.name}", "label": f"labels/{split}/{image.stem}.txt",
                "_source_image": image, "_knives": knives}

    with ThreadPoolExecutor(max_workers=workers) as pool:
        records = list(pool.map(read, images))
    if set(r["split"] for r in records) != {"train", "val", "test"}:
        raise ValueError("recording-day split lacks train, val or test coverage")
    # Report and refuse literal cross-day copies before writing a new corpus.
    hashes: dict[str, set[str]] = {}
    for row in records:
        hashes.setdefault(row["sha256"], set()).add(row["split"])
    if any(len(splits) > 1 for splits in hashes.values()):
        raise ValueError("publisher source contains identical image bytes across recording-day splits")
    output.mkdir(parents=True)
    for row in records:
        target = output / row["image"]
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.link(row.pop("_source_image"), target)
        except OSError:
            shutil.copyfile(source / "images" / row["source_name"], target)
        label = output / row["label"]
        label.parent.mkdir(parents=True, exist_ok=True)
        label.write_text("".join(line+"\n" for line in row.pop("_knives")), encoding="utf-8")
        row["label_sha256"] = hashlib.sha256(label.read_bytes()).hexdigest()
    summary = {split: {"images": sum(r["split"] == split for r in records),
                      "positive_images": sum(r["split"] == split and bool(r["boxes"]) for r in records)}
               for split in ("train", "val", "test")}
    manifest = {"schema_version": "1.0", "classes": ["knife"], "records": records, "summary": summary,
                "source": PUBLISHER, "terms": TERMS, "research_only": True,
                "production_promotion_eligible": False,
                "image_terms": "scientific purposes only", "annotation_terms": "CC0 1.0",
                "publisher_archive_expected_sha256": ARCHIVE_SHA256,
                "publisher_class_map_sha256": hashlib.sha256(names_path.read_bytes()).hexdigest(),
                "recording_day_splits": DAY_SPLITS,
                "scope": "object boxes; does not establish held-knife alert accuracy",
                "near_copy_audit": "required against actual candidate training before independent evaluation"}
    (output / "split_manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    (output / "dataset.yaml").write_text(
        f"path: {output.as_posix()}\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n  0: knife\n", encoding="utf-8")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args()
    if not 1 <= args.workers <= 4:
        parser.error("workers must be 1..4")
    manifest = prepare(args.source, args.out, args.workers)
    print(json.dumps({"status": "SCIENTIFIC_CORPUS_PREPARED", "summary": manifest["summary"],
                      "recording_days": dict(Counter(r["group"] for r in manifest["records"])),
                      "production_promotion_eligible": False}))


if __name__ == "__main__":
    main()

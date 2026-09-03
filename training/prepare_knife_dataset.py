#!/usr/bin/env python
"""Build a reproducible one-class YOLO knife dataset.

Sources:
- Open Images V5/V6 box annotations for Knife and Kitchen knife;
- human-verified Open Images knife-negative images that contain common
  confusers (phone, bottle, scissors, fork, spoon);
- the optional CC-BY-4.0 Simuletic CCTV knife sample from Hugging Face.

Open Images `test` is deliberately re-split into custom train/val groups while
Open Images `validation` remains untouched as the external test set. Every
assignment is made at image-ID level, so multiple boxes from one image cannot
leak across splits.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import shutil
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Iterable

import requests
from PIL import Image


KNIFE_MIDS = {"/m/04ctx", "/m/058qzx"}  # Knife, Kitchen knife
CONFUSER_NAMES = {"Mobile phone", "Bottle", "Scissors", "Fork", "Spoon"}
IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


def stable_fraction(value: str) -> float:
    digest = hashlib.sha256(f"visionai-knife-v1:{value}".encode()).digest()
    return int.from_bytes(digest[:8], "big") / 2**64


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_class_map(path: Path) -> dict[str, str]:
    with path.open(encoding="utf-8", newline="") as stream:
        return {row["LabelName"]: row["DisplayName"] for row in csv.DictReader(stream)}


def usable_box(row: dict[str, str]) -> bool:
    return row.get("IsGroupOf", "0") != "1" and row.get("IsDepiction", "0") != "1"


def read_boxes(path: Path, confuser_mids: set[str]) -> tuple[dict[str, list[dict[str, str]]], set[str]]:
    positives: dict[str, list[dict[str, str]]] = defaultdict(list)
    confusers: set[str] = set()
    with path.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            mid = row["LabelName"]
            if mid in KNIFE_MIDS and usable_box(row):
                positives[row["ImageID"]].append(row)
            elif mid in confuser_mids and usable_box(row):
                confusers.add(row["ImageID"])
    return dict(positives), confusers


def verified_knife_negatives(path: Path) -> set[str]:
    negatives: set[str] = set()
    with path.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            if row["LabelName"] in KNIFE_MIDS and float(row["Confidence"]) == 0:
                negatives.add(row["ImageID"])
    return negatives


def yolo_line(row: dict[str, str]) -> str:
    x1, x2 = float(row["XMin"]), float(row["XMax"])
    y1, y2 = float(row["YMin"]), float(row["YMax"])
    return f"0 {(x1 + x2) / 2:.8f} {(y1 + y2) / 2:.8f} {x2 - x1:.8f} {y2 - y1:.8f}"


def valid_image(path: Path) -> bool:
    try:
        with Image.open(path) as image:
            image.verify()
        return True
    except (OSError, ValueError):
        return False


def download_one(image_id: str, source_split: str, destination: Path) -> tuple[str, str | None]:
    if destination.is_file() and valid_image(destination):
        return image_id, None
    url = f"https://s3.amazonaws.com/open-images-dataset/{source_split}/{image_id}.jpg"
    temporary = destination.with_suffix(".jpg.part")
    try:
        with requests.get(url, timeout=(20, 90), stream=True) as response:
            response.raise_for_status()
            destination.parent.mkdir(parents=True, exist_ok=True)
            with temporary.open("wb") as stream:
                for chunk in response.iter_content(1024 * 256):
                    if chunk:
                        stream.write(chunk)
        if not valid_image(temporary):
            raise ValueError("download is not a valid image")
        temporary.replace(destination)
        return image_id, None
    except Exception as error:  # keep a complete failure manifest instead of aborting all workers
        if temporary.exists():
            temporary.unlink()
        return image_id, str(error)


def add_open_images(
    output: Path,
    source_name: str,
    source_split: str,
    boxes: dict[str, list[dict[str, str]]],
    negative_ids: set[str],
    verified_negative_ids: set[str],
    assignments: list[dict[str, object]],
    workers: int,
    negative_cap: int,
) -> None:
    records: list[tuple[str, str, list[dict[str, str]], str, bool]] = []
    for image_id, image_boxes in sorted(boxes.items()):
        if source_split == "validation":
            target_split = "test"
        else:
            target_split = "train" if stable_fraction(image_id) < 0.75 else "val"
        records.append((image_id, target_split, image_boxes, "positive", False))

    # Prefer Open Images' explicit human-negative labels, then fill the quota
    # with bbox-annotated confuser images that contain no knife box. The latter
    # are tracked as unverified and must pass the low-threshold review step.
    chosen_negatives = sorted(
        negative_ids,
        key=lambda value: (value not in verified_negative_ids, stable_fraction(f"negative:{value}")),
    )[:negative_cap]
    for image_id in chosen_negatives:
        if source_split == "validation":
            target_split = "test"
        else:
            target_split = "train" if stable_fraction(image_id) < 0.75 else "val"
        records.append((image_id, target_split, [], "hard_negative", image_id in verified_negative_ids))

    futures = {}
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for image_id, target_split, image_boxes, kind, verified_negative in records:
            image_path = output / "images" / target_split / f"oi-{source_split}-{image_id}.jpg"
            future = pool.submit(download_one, image_id, source_split, image_path)
            futures[future] = (image_id, target_split, image_boxes, kind, verified_negative, image_path)
        for future in as_completed(futures):
            image_id, target_split, image_boxes, kind, verified_negative, image_path = futures[future]
            _, error = future.result()
            if error:
                assignments.append({"source": source_name, "source_split": source_split, "image_id": image_id,
                                    "target_split": target_split, "kind": kind, "verified_negative": verified_negative,
                                    "status": "download_failed", "error": error})
                continue
            label_path = output / "labels" / target_split / f"oi-{source_split}-{image_id}.txt"
            label_path.parent.mkdir(parents=True, exist_ok=True)
            label_path.write_text("\n".join(yolo_line(row) for row in image_boxes) + ("\n" if image_boxes else ""), encoding="utf-8")
            assignments.append({"source": source_name, "source_split": source_split, "image_id": image_id,
                                "target_split": target_split, "kind": kind, "verified_negative": verified_negative, "status": "ready",
                                "boxes": len(image_boxes), "image": image_path.relative_to(output).as_posix(),
                                "label": label_path.relative_to(output).as_posix(), "sha256": sha256(image_path)})


def discover_cctv_class(root: Path) -> int | None:
    yaml_path = next(iter(sorted(root.rglob("dataset.yaml"))), None)
    if yaml_path is None:
        return None
    for raw in yaml_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip().lower()
        if ":" in line and "knife" in line:
            key = line.split(":", 1)[0].strip().lstrip("-").strip()
            if key.isdigit():
                return int(key)
    return None


def add_cctv(output: Path, root: Path, assignments: list[dict[str, object]]) -> None:
    if not root.is_dir():
        return
    knife_class = discover_cctv_class(root)
    if knife_class is None:
        raise RuntimeError(f"cannot find knife class in {root}/**/dataset.yaml")
    images = sorted(path for path in root.rglob("*") if path.suffix.lower() in IMAGE_SUFFIXES)
    for source_image in images:
        label_candidates = list(root.rglob(f"{source_image.stem}.txt"))
        if not label_candidates:
            continue
        kept = []
        for raw in label_candidates[0].read_text(encoding="utf-8").splitlines():
            fields = raw.split()
            if fields and int(float(fields[0])) == knife_class and len(fields) == 5:
                kept.append("0 " + " ".join(fields[1:]))
        if not kept:
            continue
        relative_key = source_image.relative_to(root).as_posix()
        target_split = "train" if stable_fraction(f"cctv:{relative_key}") < 0.80 else "val"
        stem = "cctv-" + hashlib.sha256(relative_key.encode()).hexdigest()[:16]
        destination = output / "images" / target_split / f"{stem}{source_image.suffix.lower()}"
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source_image, destination)
        label_path = output / "labels" / target_split / f"{stem}.txt"
        label_path.parent.mkdir(parents=True, exist_ok=True)
        label_path.write_text("\n".join(kept) + "\n", encoding="utf-8")
        assignments.append({"source": "simuletic-cctv-knife-cc-by-4.0", "source_split": "sample",
                            "image_id": relative_key, "target_split": target_split, "kind": "positive",
                            "status": "ready", "boxes": len(kept), "image": destination.relative_to(output).as_posix(),
                            "label": label_path.relative_to(output).as_posix(), "sha256": sha256(destination)})


def ensure_clean_output(output: Path) -> None:
    resolved = output.resolve()
    if resolved.name != "yolo-knife" or "datasets" not in resolved.parts:
        raise ValueError(f"refusing to replace unexpected output directory: {resolved}")
    if output.exists():
        shutil.rmtree(output)
    for split in ("train", "val", "test"):
        (output / "images" / split).mkdir(parents=True, exist_ok=True)
        (output / "labels" / split).mkdir(parents=True, exist_ok=True)


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--open-images-dir", type=Path, default=Path("datasets/external/open-images/open-images"))
    parser.add_argument("--cctv-root", type=Path, default=Path("datasets/external/cctv-knife"))
    parser.add_argument("--output", type=Path, default=Path("datasets/yolo-knife"))
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--train-negative-cap", type=int, default=240)
    parser.add_argument("--test-negative-cap", type=int, default=100)
    args = parser.parse_args(list(argv) if argv is not None else None)

    class_map = read_class_map(args.open_images_dir / "oidv7-class-descriptions.csv")
    confuser_mids = {mid for mid, name in class_map.items() if name in CONFUSER_NAMES}
    ensure_clean_output(args.output)
    assignments: list[dict[str, object]] = []
    for source_split, negative_cap in (("test", args.train_negative_cap), ("validation", args.test_negative_cap)):
        boxes, confusers = read_boxes(args.open_images_dir / f"{source_split}-annotations-bbox.csv", confuser_mids)
        verified_negatives = verified_knife_negatives(args.open_images_dir / f"{source_split}-human-labels.csv")
        hard_negatives = confusers - set(boxes)
        add_open_images(args.output, "open-images-v7", source_split, boxes, hard_negatives, verified_negatives,
                        assignments, args.workers, negative_cap)
    add_cctv(args.output, args.cctv_root, assignments)

    ready = [row for row in assignments if row["status"] == "ready"]
    counts: dict[str, dict[str, int]] = {}
    for split in ("train", "val", "test"):
        rows = [row for row in ready if row["target_split"] == split]
        counts[split] = {"images": len(rows), "positive_images": sum(row["kind"] == "positive" for row in rows),
                         "hard_negative_images": sum(row["kind"] == "hard_negative" for row in rows),
                         "knife_boxes": sum(int(row.get("boxes", 0)) for row in rows)}
    manifest = {"schema_version": "1.0", "seed": "visionai-knife-v1", "classes": ["knife"],
                "counts": counts, "failed": sum(row["status"] != "ready" for row in assignments),
                "assignments": sorted(assignments, key=lambda row: (str(row["target_split"]), str(row["source"]), str(row["image_id"]))) }
    (args.output / "split_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (args.output / "dataset.yaml").write_text("path: .\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n  0: knife\n", encoding="utf-8")
    print(json.dumps({"counts": counts, "failed": manifest["failed"]}, ensure_ascii=False))
    return 0 if all(counts[split]["images"] for split in counts) else 2


if __name__ == "__main__":
    raise SystemExit(main())

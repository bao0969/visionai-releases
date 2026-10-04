#!/usr/bin/env python
"""Build the knife-v2 one-class YOLO dataset, split by recording, not by frame.

Why v2 exists: reports/recognition-audit-20261003.md showed knife-v1 (Open
Images photos) almost never finds a knife held by a person at surveillance
scale. v2 adds people holding knives and other handled objects:

- Open Images V7 knife / kitchen-knife boxes and confuser negatives, selected
  with exactly the v1 rule and seed, so v1's 162-image Open Images test split is
  rebuilt unchanged and both models can be scored on it;
- OD-WeaponDetection "Sohas_weapon-Detection-YOLOv5" (CC BY-SA 4.0): people
  holding a knife, pistol, smartphone, purse, bill or card. Only the knife class
  becomes a box; every image without a knife is a hard negative, which is what
  teaches the model that a phone or a card in a hand is not a knife;
- OD-WeaponDetection "Knife_detection" (VOC), only for images that are not
  already in the Sohas folder (most of them are the same frames);
- optionally the Simuletic synthetic CCTV knife sample (licence is stated
  inconsistently by its publisher, so it is off unless asked for).

Leakage is the failure this file is built around. Sohas frames come from a few
recordings (ABbframe00154, ABbframe00160 ... are one camera run) and the
publisher's own train/test split puts frames of the same recording on both
sides. Here the publisher's split is ignored: every image is assigned to a
*group* (one recording, one video family or one block of consecutive web
frames), groups that share a near-duplicate picture are merged, and whole
groups are assigned to train / val / test. No group can appear in two splits.

The dHash and its distance match training/evaluate_golden_cctv.py so the
golden-set leakage check sees the same near duplicates this split saw.

Usage (Kaggle notebook or any machine with internet):

    python training/prepare_knife_v2_dataset.py \
        --open-images-dir datasets/external/open-images \
        --od-weapon-dir datasets/external/OD-WeaponDetection \
        --output datasets/yolo-knife-v2
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import shutil
import sys
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Iterable

SEED = "visionai-knife-v2"
# Open Images is selected with v1's seed so its train/val/test assignment is
# identical to knife-v1's and the Open Images test split stays comparable.
OI_SEED = "visionai-knife-v1"
NEAR_DUPLICATE_MAX_DISTANCE = 6  # same constant as training/evaluate_golden_cctv.py
# Grouping merges only true copies (a re-encode or resize stays within 0-2 bits).
# Merging at 6 was tried on Kaggle on 2026-10-04: these frames are people in
# front of plain walls, distance-6 pairs chain transitively, and one group
# swallowed 3,263 unrelated images (pistols, phones, lab and web frames alike),
# which left 4 lab images for test. Distance 3-6 similarity is still reported by
# evaluate_knife_candidates.py, as a warning rather than as a merged recording.
GROUP_MERGE_MAX_DISTANCE = 2
IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}

SOHAS_SUBDIR = Path("Weapons and similar handled objects/Sohas_weapon-Detection-YOLOv5/obj_train_data")
KNIFE_DETECTION_SUBDIR = Path("Knife_detection")
SOHAS_CLASSES = ("pistol", "smartphone", "knife", "purse", "bill", "card")  # monedero/billete/tarjeta
SOHAS_KNIFE = 2

KNIFE_MIDS = {"/m/04ctx", "/m/058qzx"}  # Knife, Kitchen knife
CONFUSER_NAMES = {"Mobile phone", "Bottle", "Scissors", "Fork", "Spoon"}

DEFAULT_FRACTIONS = {"test": 0.15, "val": 0.15}  # the rest is train

LICENSES = {
    "open-images-v7": "Annotations CC BY 4.0; images listed by Open Images as CC BY 2.0",
    "od-weapon-sohas": "CC BY-SA 4.0 (ari-dasci/OD-WeaponDetection, University of Granada)",
    "od-weapon-knife-detection": "CC BY-SA 4.0 (ari-dasci/OD-WeaponDetection, University of Granada)",
    "simuletic-cctv-knife": "Publisher text says CC BY 4.0; Kaggle metadata says CC BY-NC-SA 4.0 - resolve before shipping",
}


# --------------------------------------------------------------------------- #
# Pure helpers (no image libraries) - covered by tests/test_knife_v2_dataset.py
# --------------------------------------------------------------------------- #

def stable_fraction(value: str, seed: str = SEED) -> float:
    digest = hashlib.sha256(f"{seed}:{value}".encode()).digest()
    return int.from_bytes(digest[:8], "big") / 2**64


_LAB_SEQUENCE = re.compile(r"^([ALHM]B[bms])frame\d+$")
_LAB_ZONE_VIDEO = re.compile(r"^[a-z]+_(z\d+v\d+)_\d+$", re.IGNORECASE)
_LAB_IMG = re.compile(r"^img(\d+)v?$", re.IGNORECASE)
_NUMBERED_OBJECT = re.compile(r"^(knife|pistol|smartphone|monedero|billete|tarjeta)_(\d+)$", re.IGNORECASE)
_NAMED_VIDEO = re.compile(r"^([A-Za-z]+?)\d+$")
BLOCK = 100  # consecutive numbered web frames are kept together in blocks of this size


def sohas_group(filename: str) -> tuple[str, str, str]:
    """(kind, family, group) for an OD-WeaponDetection file name.

    kind  - "lab": recorded by the dataset authors in their own building with a
            fixed camera (the closest thing to CCTV here); "web": frames taken
            from online videos and photos.
    group - the unit that must never be split across train/val/test.
    """
    stem = Path(filename).stem
    match = _LAB_SEQUENCE.match(stem)
    if match:
        # Grouped by camera position (AB, HB, LB, MB), not by the b/m/s run:
        # held-out lab frames then come from a camera position the model never saw.
        return "lab", match.group(1), f"sohas-lab:{match.group(1)[:2]}"
    match = _LAB_ZONE_VIDEO.match(stem)
    if match:  # pistola_z3v7_01 and smartphone_z3v7_03 are the same recording
        return "lab", "zone-video", f"sohas-lab:{match.group(1).lower()}"
    if stem.upper().startswith("DSC_"):
        return "lab", "DSC", "sohas-lab:DSC"
    match = _LAB_IMG.match(stem)
    if match:
        return "lab", "img", f"sohas-lab:img-{int(match.group(1)) // BLOCK}"
    match = _NUMBERED_OBJECT.match(stem)
    if match:
        family = match.group(1).lower()
        return "web", family, f"sohas-web:{family}-{int(match.group(2)) // BLOCK}"
    match = _NAMED_VIDEO.match(stem)
    if match:
        return "web", match.group(1), f"sohas-web:{match.group(1)}"
    return "web", "other", f"sohas-web:other:{stem}"


def hamming64(left: int, right: int) -> int:
    return bin(left ^ right).count("1")


class UnionFind:
    def __init__(self, items: Iterable[str]):
        self.parent = {item: item for item in items}

    def find(self, item: str) -> str:
        root = item
        while self.parent[root] != root:
            root = self.parent[root]
        while self.parent[item] != root:
            self.parent[item], item = root, self.parent[item]
        return root

    def union(self, left: str, right: str) -> None:
        a, b = self.find(left), self.find(right)
        if a != b:
            # deterministic representative: the lexicographically smaller name
            if b < a:
                a, b = b, a
            self.parent[b] = a


def merge_near_duplicate_groups(records: list[dict], max_distance: int = GROUP_MERGE_MAX_DISTANCE) -> int:
    """Merge groups whose images are near-duplicates of each other (in place).

    Returns the number of group merges. Records without a dhash are left alone.
    Works on 64-bit ints; pairwise in numpy when available, plain Python otherwise.
    """
    hashed = [r for r in records if r.get("dhash")]
    if not hashed:
        return 0
    groups = sorted({r["group"] for r in records})
    uf = UnionFind(groups)
    values = [int(r["dhash"], 16) for r in hashed]
    merges = 0
    try:
        import numpy as np
        array = np.array(values, dtype=np.uint64)
        table = np.array([bin(i).count("1") for i in range(256)], dtype=np.uint8)
        for index in range(len(array) - 1):
            xor = np.bitwise_xor(array[index + 1:], array[index])
            distances = table[xor.view(np.uint8)].reshape(-1, 8).sum(axis=1)
            for offset in np.nonzero(distances <= max_distance)[0]:
                other = hashed[index + 1 + int(offset)]
                if uf.find(hashed[index]["group"]) != uf.find(other["group"]):
                    uf.union(hashed[index]["group"], other["group"])
                    merges += 1
    except ImportError:  # pragma: no cover - numpy is always present in practice
        for i in range(len(values)):
            for j in range(i + 1, len(values)):
                if hamming64(values[i], values[j]) <= max_distance:
                    if uf.find(hashed[i]["group"]) != uf.find(hashed[j]["group"]):
                        uf.union(hashed[i]["group"], hashed[j]["group"])
                        merges += 1
    for record in records:
        root = uf.find(record["group"])
        if root != record["group"]:
            record.setdefault("merged_from", record["group"])
            record["group"] = root
    return merges


def drop_redundant_copies(records: list[dict], max_distance: int = 2) -> list[dict]:
    """Drop Knife_detection images that are (near-)copies of a Sohas image.

    Both folders come from the same publisher and mostly hold the same frames
    under different annotation formats; keeping both would count one picture
    twice in whichever split it lands in.
    """
    sohas = [int(r["dhash"], 16) for r in records if r["source"] == "od-weapon-sohas" and r.get("dhash")]
    if not sohas:
        return records
    kept = []
    for record in records:
        if record["source"] == "od-weapon-knife-detection" and record.get("dhash"):
            value = int(record["dhash"], 16)
            if any(hamming64(value, other) <= max_distance for other in sohas):
                continue
        kept.append(record)
    return kept


def assign_group_splits(records: list[dict], fractions: dict[str, float] = DEFAULT_FRACTIONS,
                        seed: str = SEED, forced: dict[str, str] | None = None) -> dict[str, str]:
    """Assign every group to one split, stratified by `kind`, in place.

    Within each kind, groups are ordered by a seeded hash and filled into test,
    then val, then train by image count, so each kind is represented in test
    without any group being cut. `forced` maps kind -> split for kinds that must
    go entirely to one split (e.g. lab -> test for an out-of-scene check).
    Records that already carry a split (Open Images) are left untouched.
    """
    forced = forced or {}
    # A merged group can hold records of more than one kind; it is stratified
    # under its majority kind so it is counted (and assigned) exactly once.
    kinds_of: dict[str, Counter] = defaultdict(Counter)
    for record in records:
        if not record.get("split"):
            kinds_of[record["group"]][record["kind"]] += 1
    by_kind: dict[str, Counter] = defaultdict(Counter)
    for group, kinds in kinds_of.items():
        by_kind[sorted(kinds.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]][group] = sum(kinds.values())
    assignment: dict[str, str] = {}
    for kind, counts in sorted(by_kind.items()):
        if kind in forced:
            for group in counts:
                assignment[group] = forced[kind]
            continue
        total = sum(counts.values())
        ordered = sorted(counts, key=lambda group: stable_fraction(f"group:{group}", seed))
        filled = 0
        test_end = fractions.get("test", 0) * total
        val_end = test_end + fractions.get("val", 0) * total
        for group in ordered:
            if filled < test_end:
                split = "test"
            elif filled < val_end:
                split = "val"
            else:
                split = "train"
            assignment[group] = split
            filled += counts[group]
    for record in records:
        if not record.get("split"):
            record["split"] = assignment[record["group"]]
    return assignment


def check_no_group_leak(records: list[dict]) -> list[str]:
    """Groups that appear in more than one split (must be empty)."""
    seen: dict[str, set[str]] = defaultdict(set)
    for record in records:
        seen[record["group"]].add(record["split"])
    return sorted(group for group, splits in seen.items() if len(splits) > 1)


def sohas_label_lines(text: str) -> tuple[list[str], list[str]]:
    """Knife boxes as one-class YOLO lines, and the names of non-knife objects."""
    knives, others = [], []
    for raw in text.splitlines():
        parts = raw.split()
        if len(parts) != 5:
            continue
        cls = int(float(parts[0]))
        if cls == SOHAS_KNIFE:
            knives.append("0 " + " ".join(parts[1:]))
        elif 0 <= cls < len(SOHAS_CLASSES):
            others.append(SOHAS_CLASSES[cls])
    return knives, others


def box_areas(lines: Iterable[str]) -> list[float]:
    areas = []
    for line in lines:
        parts = line.split()
        if len(parts) == 5:
            areas.append(float(parts[3]) * float(parts[4]))
    return areas


def voc_to_yolo(xml_text: str, image_size: tuple[int, int] | None = None) -> list[str]:
    root = ET.fromstring(xml_text)
    width = float(root.findtext("size/width") or 0)
    height = float(root.findtext("size/height") or 0)
    if (width <= 0 or height <= 0) and image_size:
        width, height = image_size
    if width <= 0 or height <= 0:
        return []
    lines = []
    for obj in root.findall("object"):
        name = (obj.findtext("name") or "").lower()
        if "knife" not in name and "cuchillo" not in name:
            continue
        box = obj.find("bndbox")
        x1, y1, x2, y2 = (float(box.findtext(key)) for key in ("xmin", "ymin", "xmax", "ymax"))
        x1, x2 = max(0.0, min(x1, x2)), min(width, max(x1, x2))
        y1, y2 = max(0.0, min(y1, y2)), min(height, max(y1, y2))
        if x2 <= x1 or y2 <= y1:
            continue
        lines.append(f"0 {(x1 + x2) / 2 / width:.6f} {(y1 + y2) / 2 / height:.6f} "
                     f"{(x2 - x1) / width:.6f} {(y2 - y1) / height:.6f}")
    return lines


# --------------------------------------------------------------------------- #
# File / image helpers
# --------------------------------------------------------------------------- #

def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def difference_hash(path: Path) -> str | None:
    """Identical to training/evaluate_golden_cctv.py::_difference_hash."""
    try:
        from PIL import Image
        with Image.open(path) as image:
            small = image.convert("L").resize((9, 8), Image.Resampling.LANCZOS)
            pixels = list(small.tobytes())
    except Exception:
        return None
    bits = 0
    for row in range(8):
        for column in range(8):
            bits = (bits << 1) | (1 if pixels[row * 9 + column] > pixels[row * 9 + column + 1] else 0)
    return f"{bits:016x}"


def image_size(path: Path) -> tuple[int, int] | None:
    try:
        from PIL import Image
        with Image.open(path) as image:
            return image.size
    except Exception:
        return None


# --------------------------------------------------------------------------- #
# Sources
# --------------------------------------------------------------------------- #

def collect_sohas(root: Path) -> list[dict]:
    base = root / SOHAS_SUBDIR
    if not base.is_dir():
        raise FileNotFoundError(f"Sohas YOLOv5 folder not found: {base}")
    records = []
    for publisher_split in ("train", "test"):
        folder = base / "images" / publisher_split
        if not folder.is_dir():
            print(f"warning: {folder} is missing", flush=True)
            continue
        for image in sorted(folder.iterdir()):
            if image.suffix.lower() not in IMAGE_SUFFIXES:
                continue
            label = base / "labels" / publisher_split / f"{image.stem}.txt"
            if not label.is_file():
                continue  # unlabeled frame: neither a positive nor a verified negative
            knives, others = sohas_label_lines(label.read_text(encoding="utf-8", errors="replace"))
            kind, family, group = sohas_group(image.name)
            records.append({
                "source": "od-weapon-sohas", "source_path": str(image), "source_name": image.name,
                "publisher_split": publisher_split, "kind": kind, "family": family, "group": group,
                "labels": knives, "negative_objects": sorted(set(others)) if not knives else [],
            })
    return records


def collect_knife_detection(root: Path, known_stems: set[str]) -> list[dict]:
    base = root / KNIFE_DETECTION_SUBDIR
    if not (base / "Images").is_dir():
        print(f"warning: {base / 'Images'} is missing; Knife_detection extras skipped", flush=True)
        return []
    records = []
    for image in sorted((base / "Images").iterdir()):
        if image.suffix.lower() not in IMAGE_SUFFIXES or image.stem in known_stems:
            continue
        xml = base / "annotations" / f"{image.stem}.xml"
        if not xml.is_file():
            continue
        lines = voc_to_yolo(xml.read_text(encoding="utf-8", errors="replace"), image_size(image))
        if not lines:
            continue
        kind, family, group = sohas_group(image.name)
        records.append({
            "source": "od-weapon-knife-detection", "source_path": str(image), "source_name": image.name,
            "publisher_split": "", "kind": kind, "family": family, "group": group,
            "labels": lines, "negative_objects": [],
        })
    return records


def collect_simuletic(root: Path) -> list[dict]:
    """Simuletic sample: YOLO labels with classes person=0, knife=1 (from its dataset.yaml)."""
    if not root.is_dir():
        return []
    knife_class = 1
    yaml_path = next(iter(sorted(root.rglob("dataset.yaml"))), None)
    if yaml_path:
        for raw in yaml_path.read_text(encoding="utf-8").splitlines():
            line = raw.strip().lower()
            if ":" in line and "knife" in line and line.split(":", 1)[0].strip().isdigit():
                knife_class = int(line.split(":", 1)[0].strip())
    records = []
    for image in sorted(p for p in root.rglob("*") if p.suffix.lower() in IMAGE_SUFFIXES):
        candidates = list(image.parent.parent.glob(f"labels/{image.stem}.txt")) or list(root.rglob(f"{image.stem}.txt"))
        if not candidates:
            continue
        lines = []
        for raw in candidates[0].read_text(encoding="utf-8").splitlines():
            parts = raw.split()
            if len(parts) == 5 and int(float(parts[0])) == knife_class:
                lines.append("0 " + " ".join(parts[1:]))
        relative = image.relative_to(root).as_posix()
        records.append({
            "source": "simuletic-cctv-knife", "source_path": str(image), "source_name": relative,
            "publisher_split": "", "kind": "synthetic", "family": "simuletic",
            # every synthetic image is its own group; synthetic data never goes to test
            "group": f"simuletic:{relative}", "labels": lines, "negative_objects": [],
        })
    return records


OI_URLS = {
    "oidv7-class-descriptions.csv": [
        "https://storage.googleapis.com/openimages/v7/oidv7-class-descriptions.csv",
    ],
    "test-annotations-bbox.csv": [
        "https://storage.googleapis.com/openimages/v5/test-annotations-bbox.csv",
        "https://storage.googleapis.com/openimages/2018_04/test/test-annotations-bbox.csv",
    ],
    "validation-annotations-bbox.csv": [
        "https://storage.googleapis.com/openimages/v5/validation-annotations-bbox.csv",
        "https://storage.googleapis.com/openimages/2018_04/validation/validation-annotations-bbox.csv",
    ],
    "test-human-labels.csv": [
        "https://storage.googleapis.com/openimages/v7/oidv7-test-annotations-human-imagelabels.csv",
        "https://storage.googleapis.com/openimages/v5/test-annotations-human-imagelabels-boxable.csv",
        "https://storage.googleapis.com/openimages/2018_04/test/test-annotations-human-imagelabels.csv",
    ],
    "validation-human-labels.csv": [
        "https://storage.googleapis.com/openimages/v7/oidv7-val-annotations-human-imagelabels.csv",
        "https://storage.googleapis.com/openimages/v5/validation-annotations-human-imagelabels-boxable.csv",
        "https://storage.googleapis.com/openimages/2018_04/validation/validation-annotations-human-imagelabels.csv",
    ],
}


def download(url: str, destination: Path, timeout: tuple[int, int] = (20, 300)) -> None:
    import requests
    temporary = destination.with_suffix(destination.suffix + ".part")
    with requests.get(url, timeout=timeout, stream=True) as response:
        response.raise_for_status()
        destination.parent.mkdir(parents=True, exist_ok=True)
        with temporary.open("wb") as stream:
            for chunk in response.iter_content(1 << 20):
                if chunk:
                    stream.write(chunk)
    temporary.replace(destination)


def ensure_open_images_csvs(directory: Path) -> None:
    for name, urls in OI_URLS.items():
        target = directory / name
        if target.is_file() and target.stat().st_size > 0:
            continue
        errors = []
        for url in urls:
            try:
                print(f"downloading {name} from {url}", flush=True)
                download(url, target)
                break
            except Exception as error:  # try the next mirror
                errors.append(f"{url}: {error}")
        else:
            raise RuntimeError(f"cannot download {name}:\n  " + "\n  ".join(errors))


def _usable_box(row: dict[str, str]) -> bool:
    return row.get("IsGroupOf", "0") != "1" and row.get("IsDepiction", "0") != "1"


def collect_open_images(directory: Path, download_dir: Path, workers: int,
                        train_negative_cap: int, test_negative_cap: int) -> list[dict]:
    """The knife-v1 Open Images selection, unchanged (seed visionai-knife-v1)."""
    ensure_open_images_csvs(directory)
    with (directory / "oidv7-class-descriptions.csv").open(encoding="utf-8", newline="") as stream:
        class_map = {row["LabelName"]: row["DisplayName"] for row in csv.DictReader(stream)}
    confuser_mids = {mid for mid, name in class_map.items() if name in CONFUSER_NAMES}
    wanted: list[tuple[str, str, list[str], str]] = []
    for source_split, negative_cap in (("test", train_negative_cap), ("validation", test_negative_cap)):
        positives: dict[str, list[str]] = defaultdict(list)
        confusers: set[str] = set()
        with (directory / f"{source_split}-annotations-bbox.csv").open(encoding="utf-8", newline="") as stream:
            for row in csv.DictReader(stream):
                if row["LabelName"] in KNIFE_MIDS and _usable_box(row):
                    x1, x2, y1, y2 = (float(row[k]) for k in ("XMin", "XMax", "YMin", "YMax"))
                    positives[row["ImageID"]].append(
                        f"0 {(x1 + x2) / 2:.8f} {(y1 + y2) / 2:.8f} {x2 - x1:.8f} {y2 - y1:.8f}")
                elif row["LabelName"] in confuser_mids and _usable_box(row):
                    confusers.add(row["ImageID"])
        verified: set[str] = set()
        with (directory / f"{source_split}-human-labels.csv").open(encoding="utf-8", newline="") as stream:
            for row in csv.DictReader(stream):
                if row.get("LabelName") in KNIFE_MIDS and float(row.get("Confidence", 1)) == 0:
                    verified.add(row["ImageID"])
        negatives = sorted(confusers - set(positives),
                           key=lambda v: (v not in verified, stable_fraction(f"negative:{v}", OI_SEED)))[:negative_cap]
        for image_id, lines in sorted(positives.items()):
            wanted.append((source_split, image_id, lines, "positive"))
        for image_id in negatives:
            wanted.append((source_split, image_id, [], "hard_negative"))

    def fetch(item):
        source_split, image_id, lines, kind = item
        target = download_dir / source_split / f"{image_id}.jpg"
        if not (target.is_file() and target.stat().st_size > 0):
            try:
                download(f"https://s3.amazonaws.com/open-images-dataset/{source_split}/{image_id}.jpg", target, (20, 90))
            except Exception as error:
                return item, None, str(error)
        return item, target, None

    records, failed = [], 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for future in as_completed([pool.submit(fetch, item) for item in wanted]):
            (source_split, image_id, lines, kind), path, error = future.result()
            if error:
                failed += 1
                continue
            if source_split == "validation":
                split = "test"
            else:
                split = "train" if stable_fraction(image_id, OI_SEED) < 0.75 else "val"
            records.append({
                "source": "open-images-v7", "source_path": str(path), "source_name": f"{source_split}/{image_id}.jpg",
                "publisher_split": source_split, "kind": "open_images", "family": kind,
                "group": f"oi:{image_id}", "labels": lines, "negative_objects": ["oi-confuser"] if not lines else [],
                "split": split,
            })
    if failed:
        print(f"open images: {failed} downloads failed (kept out, listed as missing)", flush=True)
    return records


# --------------------------------------------------------------------------- #
# Build
# --------------------------------------------------------------------------- #

def ensure_clean_output(output: Path) -> None:
    resolved = output.resolve()
    if not resolved.name.startswith("yolo-knife-v2") or "datasets" not in resolved.parts:
        raise ValueError(f"refusing to replace unexpected output directory: {resolved}")
    if output.exists():
        shutil.rmtree(output)
    for split in ("train", "val", "test"):
        (output / "images" / split).mkdir(parents=True, exist_ok=True)
        (output / "labels" / split).mkdir(parents=True, exist_ok=True)


def materialise(records: list[dict], output: Path, workers: int) -> None:
    def write(record):
        source = Path(record["source_path"])
        key = hashlib.sha256(f"{record['source']}:{record['source_name']}".encode()).hexdigest()[:16]
        prefix = {"open-images-v7": "oi", "od-weapon-sohas": "sohas", "od-weapon-knife-detection": "kd",
                  "simuletic-cctv-knife": "sim"}[record["source"]]
        stem = f"{prefix}-{key}"
        image = output / "images" / record["split"] / f"{stem}{source.suffix.lower()}"
        shutil.copy2(source, image)
        label = output / "labels" / record["split"] / f"{stem}.txt"
        label.write_text("".join(f"{line}\n" for line in record["labels"]), encoding="utf-8")
        record["image"] = image.relative_to(output).as_posix()
        record["label"] = label.relative_to(output).as_posix()
        record["sha256"] = sha256_file(image)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(write, records))


def summarise(records: list[dict]) -> dict:
    summary: dict[str, dict] = {}
    for split in ("train", "val", "test"):
        rows = [r for r in records if r["split"] == split]
        areas = sorted(a for r in rows for a in box_areas(r["labels"]))
        summary[split] = {
            "images": len(rows),
            "positive_images": sum(bool(r["labels"]) for r in rows),
            "negative_images": sum(not r["labels"] for r in rows),
            "knife_boxes": len(areas),
            "knife_boxes_under_0_5pct_of_frame": sum(a < 0.005 for a in areas),
            "groups": len({r["group"] for r in rows}),
            "by_kind": dict(Counter(r["kind"] for r in rows)),
            "by_source": dict(Counter(r["source"] for r in rows)),
            "negatives_by_object": dict(Counter(o for r in rows if not r["labels"] for o in (r["negative_objects"] or ["none"]))),
        }
    # Near-duplicate merging is transitive: one white wall can chain a whole room
    # into a single group. That is safe (it only makes the split coarser) but it
    # decides how much lab data is left for training, so it is shown.
    sizes = Counter(r["group"] for r in records if r["kind"] != "open_images")
    split_of = {r["group"]: r["split"] for r in records}
    summary["largest_groups"] = [{"group": g, "images": n, "split": split_of[g]} for g, n in sizes.most_common(12)]
    return summary


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--od-weapon-dir", type=Path, required=True,
                        help="clone of ari-dasci/OD-WeaponDetection (only the Sohas YOLOv5 and Knife_detection folders are read)")
    parser.add_argument("--open-images-dir", type=Path, default=None,
                        help="folder for the Open Images CSVs (downloaded if missing); omit to skip Open Images")
    parser.add_argument("--open-images-download-dir", type=Path, default=None)
    parser.add_argument("--simuletic-dir", type=Path, default=None,
                        help="Simuletic CCTV knife sample; off by default because its licence is stated inconsistently")
    parser.add_argument("--output", type=Path, default=Path("datasets/yolo-knife-v2"))
    parser.add_argument("--lab-policy", choices=("split", "test-only"), default="split",
                        help="split: lab recordings are split by recording like everything else; "
                             "test-only: every lab image is held out (out-of-scene check, no lab data in training)")
    parser.add_argument("--test-fraction", type=float, default=DEFAULT_FRACTIONS["test"])
    parser.add_argument("--val-fraction", type=float, default=DEFAULT_FRACTIONS["val"])
    parser.add_argument("--workers", type=int, default=16)
    parser.add_argument("--train-negative-cap", type=int, default=240)
    parser.add_argument("--test-negative-cap", type=int, default=100)
    args = parser.parse_args(list(argv) if argv is not None else None)

    records = collect_sohas(args.od_weapon_dir)
    known = {Path(r["source_name"]).stem for r in records}
    extra = collect_knife_detection(args.od_weapon_dir, known)
    print(f"sohas: {len(records)} labelled images; knife_detection extras: {len(extra)}", flush=True)
    records += extra
    if args.simuletic_dir:
        simuletic = collect_simuletic(args.simuletic_dir)
        print(f"simuletic: {len(simuletic)} images", flush=True)
        records += simuletic

    # Near-duplicate grouping before any split decision.
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for record, value in zip(records, pool.map(lambda r: difference_hash(Path(r["source_path"])), records)):
            record["dhash"] = value
    before = len(records)
    records = drop_redundant_copies(records)
    print(f"dropped {before - len(records)} Knife_detection images that are copies of Sohas frames", flush=True)
    merges = merge_near_duplicate_groups(records)
    print(f"near-duplicate merges: {merges}", flush=True)

    # Synthetic images train only; lab policy as requested.
    for record in records:
        if record["kind"] == "synthetic":
            record["split"] = "train" if stable_fraction(record["group"]) < 0.8 else "val"
    forced = {"lab": "test"} if args.lab_policy == "test-only" else {}
    assign_group_splits(records, {"test": args.test_fraction, "val": args.val_fraction}, forced=forced)

    if args.open_images_dir:
        download_dir = args.open_images_download_dir or (args.open_images_dir / "images")
        records += collect_open_images(args.open_images_dir, download_dir, args.workers,
                                       args.train_negative_cap, args.test_negative_cap)

    leaks = check_no_group_leak(records)
    if leaks:
        print(json.dumps({"status": "LEAKED", "groups_in_two_splits": leaks[:20]}))
        return 3

    ensure_clean_output(args.output)
    materialise(records, args.output, args.workers)

    summary = summarise(records)
    output = args.output.resolve()
    (args.output / "dataset.yaml").write_text(
        f"path: {output.as_posix()}\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n  0: knife\n",
        encoding="utf-8")
    train_groups = sorted({r["group"] for r in records if r["split"] in ("train", "val")})
    (args.output / "training_groups.json").write_text(json.dumps({
        "comment": "Pass to training/evaluate_golden_cctv.py --training-manifest. Groups used for training/validation.",
        "video_ids": train_groups, "session_ids": [], "near_duplicate_groups": train_groups,
    }, indent=2) + "\n", encoding="utf-8")
    for record in records:
        record.pop("source_path", None)
        record["boxes"] = len(record["labels"])
        record["box_areas"] = [round(a, 6) for a in box_areas(record["labels"])]
        record.pop("labels", None)
    manifest = {
        "schema_version": "1.0", "seed": SEED, "open_images_seed": OI_SEED, "classes": ["knife"],
        "lab_policy": args.lab_policy, "group_merge_max_distance": GROUP_MERGE_MAX_DISTANCE,
        "near_duplicate_merges": merges, "summary": summary,
        "licenses": {s: LICENSES[s] for s in sorted({r["source"] for r in records})},
        "records": sorted(records, key=lambda r: (r["split"], r["source"], r["source_name"])),
    }
    (args.output / "split_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    attribution = ["# Data sources and licences for knife-v2", ""]
    attribution += [f"- **{source}**: {text}" for source, text in manifest["licenses"].items()]
    attribution += ["", "CC BY-SA 4.0 sources require attribution and may require sharing adapted material under the "
                    "same licence. Check whether that applies to trained weights before shipping them commercially."]
    (args.output / "ATTRIBUTION.md").write_text("\n".join(attribution) + "\n", encoding="utf-8")
    print(json.dumps({"status": "READY", "output": str(output), "summary": summary}, ensure_ascii=False, indent=1))
    return 0 if all(summary[s]["images"] for s in ("train", "val", "test")) else 2


if __name__ == "__main__":
    sys.exit(main())

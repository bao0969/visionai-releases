#!/usr/bin/env python
"""Build the knife-v3 fine-tuning dataset: knife-v2's data plus large and hand-held knives.

Why v3 exists: on 2026-10-05 the deployed knife-v2 missed both knife holds
witnessed on the office camera. The knife was large (25-30% of the frame
height), held upright in a hand close to the lens, and v2 scored it 0.01-0.05.
v2's public test agrees: knives >= 2% of the frame were found in only 24.1% of
images. v2 was trained mostly on small knives (Sohas lab frames) and only 305
Open Images photos, so large, close-up and hand-held knives are under-represented.

v3 keeps every v2 split decision and adds:

- every usable Knife / Kitchen knife image of the Open Images V7 *train* split
  (about 700, mostly large knives close to the lens). v1/v2 used only Open
  Images test/validation images, so these cannot duplicate them. Only ~30 of
  them have a person box and 5 a hand box, so they are not filtered on that.
- COCO 2017 images in which a knife box overlaps a person box (a knife at hand:
  cutting, eating, holding). COCO labels every knife in an image, so an
  unlabelled knife is not taught as background. train2017 goes to train/val,
  val2017 to test.
- COCO 2017 hard negatives: images with a person and an object that is held
  or sits on an office desk like a knife would (phone, fork, spoon, scissors,
  toothbrush, remote, laptop, keyboard, mouse, monitor, bottle, cup) and no
  knife annotation. COCO's labels are exhaustive per category, so "no knife
  box" is a verified negative. The first fine-tune without them raised false
  knives on the office camera's fluorescent ceiling-light strips.
- the Simuletic synthetic CCTV sample (train/val only, as in v2).

The Open Images train images are split train/val/test by image id; their test
part and COCO val2017 are reported as their own slices.

Keeping v2's splits: the local OD-WeaponDetection copy is not the copy v2 was
built from on Kaggle, so v2's dataset cannot be rebuilt byte for byte. Each
local image is looked up in v2's split_manifest.json by SHA-256 (v2 copied
source bytes unchanged) and keeps v2's split; an image v2 never saw keeps the
split v2 gave its group; only groups v2 never saw get a new assignment. Test
images whose difference hash is within 2 bits of any training image (v2's or
v3's) are dropped from test, so neither model is scored on what it trained on.

    python training/prepare_knife_v3_dataset.py \
        --v2-manifest knife-v2/split_manifest.json \
        --od-weapon-dir raw/od_weapon_detection \
        --open-images-dir datasets/external/open-images/open-images \
        --open-images-train-csv datasets/external/open-images/train-knife/train-bbox-knife-hand-person.csv \
        --coco-annotations datasets/external/coco/annotations \
        --simuletic-dir datasets/external/cctv-knife \
        --output datasets/yolo-knife-v3
"""
from __future__ import annotations

import argparse
import csv
import json
import shutil
import sys
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Iterable

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from training.prepare_knife_v2_dataset import (  # noqa: E402
    KNIFE_MIDS, LICENSES, assign_group_splits, box_areas, check_no_group_leak, collect_knife_detection,
    collect_open_images, collect_simuletic, collect_sohas, difference_hash, download, drop_redundant_copies,
    hamming64, sha256_file, stable_fraction, summarise,
)

SEED = "visionai-knife-v3"
TEST_COPY_MAX_DISTANCE = 2
COCO_KNIFE, COCO_PERSON = 49, 1
# cell phone, fork, spoon, scissors, toothbrush, remote, laptop, keyboard, mouse, tv, bottle, cup
COCO_CONFUSERS = {77: "smartphone", 48: "fork", 50: "spoon", 87: "scissors", 90: "toothbrush", 75: "remote",
                  73: "laptop", 76: "keyboard", 74: "mouse", 72: "monitor", 44: "bottle", 47: "cup"}
LICENSES = {**LICENSES, "open-images-v7-train": LICENSES["open-images-v7"],
            "coco-2017": "Annotations CC BY 4.0; images keep their Flickr licences (some are non-commercial) - "
                         "resolve before shipping commercially"}
PREFIX = {"open-images-v7": "oi", "open-images-v7-train": "oit", "coco-2017": "coco", "od-weapon-sohas": "sohas",
          "od-weapon-knife-detection": "kd", "simuletic-cctv-knife": "sim"}


# --------------------------------------------------------------------------- #
# Pure helpers - covered by tests/test_knife_v3_dataset.py
# --------------------------------------------------------------------------- #

def boxes_intersect(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> bool:
    """Boxes as (x1, y1, x2, y2); touching edges do not count."""
    return min(a[2], b[2]) > max(a[0], b[0]) and min(a[3], b[3]) > max(a[1], b[1])


def yolo_line(x1: float, y1: float, x2: float, y2: float) -> str:
    return f"0 {(x1 + x2) / 2:.8f} {(y1 + y2) / 2:.8f} {x2 - x1:.8f} {y2 - y1:.8f}"


def open_images_knives(rows: Iterable[dict[str, str]]) -> dict[str, list[str]]:
    """Image id -> one-class YOLO lines for every Open Images image with a usable knife box.

    An image is skipped entirely when any of its knife boxes is a group-of or a
    depiction box: such an image would teach the model a wrong box, and leaving
    the other knife unlabelled would teach it that a knife is background.
    """
    knives: dict[str, list[str]] = defaultdict(list)
    unusable: set[str] = set()
    for row in rows:
        if row.get("LabelName") not in KNIFE_MIDS:
            continue
        try:
            x1, x2, y1, y2 = (float(row[k]) for k in ("XMin", "XMax", "YMin", "YMax"))
        except (KeyError, TypeError, ValueError):
            continue  # a truncated row
        if row.get("IsGroupOf", "0") == "1" or row.get("IsDepiction", "0") == "1":
            unusable.add(row["ImageID"])
        else:
            knives[row["ImageID"]].append(yolo_line(x1, y1, x2, y2))
    return {image_id: lines for image_id, lines in knives.items() if image_id not in unusable}


def coco_knives_at_hand(instances: dict) -> dict[int, dict]:
    """COCO image id -> {file_name, lines} for images where a knife box overlaps a person box.

    A crowd box marks a region of unlabelled objects, so an image with a crowd
    knife is skipped.
    """
    images = {image["id"]: image for image in instances["images"]}
    knives: dict[int, list[tuple[float, float, float, float]]] = defaultdict(list)
    people: dict[int, list[tuple[float, float, float, float]]] = defaultdict(list)
    crowded: set[int] = set()
    for annotation in instances["annotations"]:
        category = annotation["category_id"]
        if category not in (COCO_KNIFE, COCO_PERSON):
            continue
        x, y, w, h = annotation["bbox"]
        if category == COCO_KNIFE and annotation.get("iscrowd"):
            crowded.add(annotation["image_id"])
        elif w > 0 and h > 0:
            (knives if category == COCO_KNIFE else people)[annotation["image_id"]].append((x, y, x + w, y + h))
    chosen: dict[int, dict] = {}
    for image_id, boxes in knives.items():
        if image_id in crowded or not any(boxes_intersect(k, p) for k in boxes for p in people.get(image_id, [])):
            continue
        image = images[image_id]
        width, height = float(image["width"]), float(image["height"])
        chosen[image_id] = {"file_name": image["file_name"], "lines": [
            yolo_line(x1 / width, y1 / height, min(x2, width) / width, min(y2, height) / height)
            for x1, y1, x2, y2 in boxes]}
    return chosen


def coco_hard_negatives(instances: dict) -> dict[int, dict]:
    """COCO image id -> {file_name, objects} for images with a person and a confuser but no knife at all."""
    images = {image["id"]: image for image in instances["images"]}
    categories: dict[int, set[int]] = defaultdict(set)
    for annotation in instances["annotations"]:
        categories[annotation["image_id"]].add(annotation["category_id"])
    chosen: dict[int, dict] = {}
    for image_id, present in categories.items():
        objects = sorted(COCO_CONFUSERS[c] for c in present & COCO_CONFUSERS.keys())
        if COCO_KNIFE in present or COCO_PERSON not in present or not objects:
            continue
        chosen[image_id] = {"file_name": images[image_id]["file_name"], "objects": objects}
    return chosen


def id_split(value: str) -> str:
    fraction = stable_fraction(f"split:{value}", SEED)
    return "test" if fraction < 0.10 else "val" if fraction < 0.20 else "train"


def inherit_v2_splits(records: list[dict], v2_records: list[dict]) -> Counter:
    """Give each local record v2's split: by file hash, else by v2's split of its group.

    Returns how each record was decided. Records left without a split belong to
    groups v2 never saw.
    """
    by_sha = {r["sha256"]: r for r in v2_records if r.get("sha256")}
    group_split = {r["group"]: r["split"] for r in v2_records}
    decided: Counter = Counter()
    for record in records:
        if record.get("split"):
            continue
        match = by_sha.get(record.get("sha256"))
        if match:
            record["split"], record["group"] = match["split"], match["group"]
            decided["same_file_in_v2"] += 1
        elif record["group"] in group_split:
            record["split"] = group_split[record["group"]]
            decided["group_in_v2"] += 1
    return decided


def drop_test_copies(records: list[dict], v2_records: list[dict],
                     max_distance: int = TEST_COPY_MAX_DISTANCE) -> tuple[list[dict], int]:
    """Remove test records that are near-copies of any v2 or v3 training/validation image."""
    seen = [int(r["dhash"], 16) for r in list(records) + list(v2_records)
            if r.get("split") in ("train", "val") and r.get("dhash")]
    kept, dropped = [], 0
    for record in records:
        if record["split"] == "test" and record.get("dhash"):
            value = int(record["dhash"], 16)
            if any(hamming64(value, other) <= max_distance for other in seen):
                dropped += 1
                continue
        kept.append(record)
    return kept, dropped


# --------------------------------------------------------------------------- #
# Build
# --------------------------------------------------------------------------- #

def fetch_all(items: list[tuple[str, str, Path]], workers: int) -> tuple[dict[str, Path], int]:
    """(key, url, target) -> {key: path}; files already on disk are not fetched again."""
    def fetch(item):
        key, url, target = item
        if not (target.is_file() and target.stat().st_size > 0):
            try:
                download(url, target, (20, 90))
            except Exception:
                return key, None
        return key, target
    paths, failed = {}, 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for future in as_completed([pool.submit(fetch, item) for item in items]):
            key, path = future.result()
            if path is None:
                failed += 1
            else:
                paths[key] = path
    return paths, failed


def collect_open_images_train(csv_path: Path, download_dir: Path, workers: int) -> tuple[list[dict], int]:
    with csv_path.open(encoding="utf-8", newline="") as stream:
        knives = open_images_knives(csv.DictReader(stream))
    print(f"open images train: {len(knives)} images with a usable knife box", flush=True)
    paths, failed = fetch_all([(image_id, f"https://s3.amazonaws.com/open-images-dataset/train/{image_id}.jpg",
                                download_dir / "train" / f"{image_id}.jpg") for image_id in sorted(knives)], workers)
    return [{
        "source": "open-images-v7-train", "source_path": str(path), "source_name": f"train/{image_id}.jpg",
        "publisher_split": "train", "kind": "open_images_train", "family": "knife", "group": f"oit:{image_id}",
        "labels": knives[image_id], "negative_objects": [], "split": id_split(f"oit:{image_id}"),
    } for image_id, path in sorted(paths.items())], failed


def collect_coco(annotations: Path, download_dir: Path, workers: int, cap: int,
                 negative_cap: int, test_negative_cap: int) -> tuple[list[dict], int]:
    items, meta = [], {}
    for coco_split in ("train2017", "val2017"):
        instances = json.loads((annotations / f"instances_{coco_split}.json").read_text(encoding="utf-8"))
        positives = coco_knives_at_hand(instances)
        negatives = coco_hard_negatives(instances)
        print(f"coco {coco_split}: {len(positives)} images with a knife overlapping a person, "
              f"{len(negatives)} hard negatives", flush=True)
        caps = (cap, negative_cap) if coco_split == "train2017" else (None, test_negative_cap)
        for chosen, limit, kind in ((positives, caps[0], "coco_at_hand"), (negatives, caps[1], "coco_negative")):
            ids = sorted(chosen, key=lambda i: stable_fraction(f"pick:{i}", SEED))[:limit]
            for image_id in ids:
                key = f"{coco_split}/{chosen[image_id]['file_name']}"
                meta[key] = (coco_split, image_id, kind, chosen[image_id])
                items.append((key, f"http://images.cocodataset.org/{key}", download_dir / key))
    paths, failed = fetch_all(items, workers)
    records = []
    for key, path in sorted(paths.items()):
        coco_split, image_id, kind, entry = meta[key]
        split = "test" if coco_split == "val2017" else (
            "val" if stable_fraction(f"split:coco:{image_id}", SEED) < 0.12 else "train")
        records.append({
            "source": "coco-2017", "source_path": str(path), "source_name": key, "publisher_split": coco_split,
            "kind": kind, "family": "knife" if kind == "coco_at_hand" else "negative", "group": f"coco:{image_id}",
            "labels": entry.get("lines", []), "negative_objects": entry.get("objects", []), "split": split,
        })
    return records, failed


def ensure_clean_output(output: Path) -> None:
    resolved = output.resolve()
    if not resolved.name.startswith("yolo-knife-v3") or "datasets" not in resolved.parts:
        raise ValueError(f"refusing to replace unexpected output directory: {resolved}")
    if output.exists():
        shutil.rmtree(output)
    for split in ("train", "val", "test"):
        (output / "images" / split).mkdir(parents=True, exist_ok=True)
        (output / "labels" / split).mkdir(parents=True, exist_ok=True)


def materialise(records: list[dict], output: Path, workers: int) -> None:
    import hashlib

    def write(record):
        source = Path(record["source_path"])
        key = hashlib.sha256(f"{record['source']}:{record['source_name']}".encode()).hexdigest()[:16]
        stem = f"{PREFIX[record['source']]}-{key}"
        image = output / "images" / record["split"] / f"{stem}{source.suffix.lower()}"
        shutil.copy2(source, image)
        label = output / "labels" / record["split"] / f"{stem}.txt"
        label.write_text("".join(f"{line}\n" for line in record["labels"]), encoding="utf-8")
        record["image"] = image.relative_to(output).as_posix()
        record["label"] = label.relative_to(output).as_posix()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(write, records))


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--v2-manifest", type=Path, required=True, help="knife-v2 split_manifest.json")
    parser.add_argument("--od-weapon-dir", type=Path, required=True)
    parser.add_argument("--open-images-dir", type=Path, required=True,
                        help="Open Images test/validation CSVs (v1/v2 selection)")
    parser.add_argument("--open-images-train-csv", type=Path, required=True,
                        help="Open Images train bbox CSV, at least the knife rows")
    parser.add_argument("--coco-annotations", type=Path, required=True,
                        help="folder with COCO 2017 instances_train2017.json and instances_val2017.json")
    parser.add_argument("--coco-download-dir", type=Path, default=None)
    parser.add_argument("--open-images-download-dir", type=Path, default=None)
    parser.add_argument("--simuletic-dir", type=Path, default=None)
    parser.add_argument("--coco-cap", type=int, default=1500, help="COCO train2017 knife images at most")
    parser.add_argument("--coco-negative-cap", type=int, default=1500, help="COCO train2017 hard negatives at most")
    parser.add_argument("--coco-test-negative-cap", type=int, default=300, help="COCO val2017 hard negatives")
    parser.add_argument("--output", type=Path, default=Path("datasets/yolo-knife-v3"))
    parser.add_argument("--workers", type=int, default=16)
    args = parser.parse_args(list(argv) if argv is not None else None)

    v2 = json.loads(args.v2_manifest.read_text(encoding="utf-8"))
    v2_records = v2["records"]

    records = collect_sohas(args.od_weapon_dir)
    known = {Path(r["source_name"]).stem for r in records}
    records += collect_knife_detection(args.od_weapon_dir, known)
    if args.simuletic_dir:
        records += collect_simuletic(args.simuletic_dir)
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        hashes = pool.map(lambda r: (sha256_file(Path(r["source_path"])), difference_hash(Path(r["source_path"]))),
                          records)
        for record, (sha, dhash) in zip(records, hashes, strict=True):
            record["sha256"], record["dhash"] = sha, dhash
    records = drop_redundant_copies(records)
    for record in records:
        if record["kind"] == "synthetic":
            record["split"] = "train" if stable_fraction(record["group"], "visionai-knife-v2") < 0.8 else "val"
    decided = inherit_v2_splits(records, v2_records)
    new_groups = sorted({r["group"] for r in records if not r.get("split")})
    assign_group_splits(records, {"test": 0.15, "val": 0.15}, seed=SEED)
    decided["new_group"] = sum(r["group"] in set(new_groups) for r in records)
    print(f"od-weapon/simuletic: {len(records)} images; split decided by {dict(decided)}", flush=True)

    download_dir = args.open_images_download_dir or (args.open_images_dir / "images")
    open_images = collect_open_images(args.open_images_dir, download_dir, args.workers, 240, 100)
    oi_train, oi_failed = collect_open_images_train(args.open_images_train_csv, download_dir, args.workers)
    coco, coco_failed = collect_coco(args.coco_annotations, args.coco_download_dir or args.coco_annotations.parent,
                                     args.workers, args.coco_cap, args.coco_negative_cap, args.coco_test_negative_cap)
    print(f"open images train: {len(oi_train)} downloaded, {oi_failed} failed; "
          f"coco: {len(coco)} downloaded, {coco_failed} failed", flush=True)
    extra = open_images + oi_train + coco
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for record, (sha, dhash) in zip(extra, pool.map(
                lambda r: (sha256_file(Path(r["source_path"])), difference_hash(Path(r["source_path"]))), extra), strict=True):
            record["sha256"], record["dhash"] = sha, dhash
    records += extra

    records, dropped = drop_test_copies(records, v2_records)
    print(f"dropped {dropped} test images that are near-copies of a training image", flush=True)
    leaks = check_no_group_leak(records)
    if leaks:
        print(json.dumps({"status": "LEAKED", "groups_in_two_splits": leaks[:20]}))
        return 3
    v2_trained = {r["sha256"] for r in v2_records if r["split"] in ("train", "val")}
    test_seen_by_v2 = sum(r["split"] == "test" and r["sha256"] in v2_trained for r in records)
    if test_seen_by_v2:
        print(json.dumps({"status": "LEAKED", "test_images_v2_trained_on": test_seen_by_v2}))
        return 3

    ensure_clean_output(args.output)
    materialise(records, args.output, args.workers)

    summary = summarise(records)
    output = args.output.resolve()
    (args.output / "dataset.yaml").write_text(
        f"path: {output.as_posix()}\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n  0: knife\n",
        encoding="utf-8")
    train_groups = sorted({r["group"] for r in records if r["split"] in ("train", "val")}
                          | {r["group"] for r in v2_records if r["split"] in ("train", "val")})
    (args.output / "training_groups.json").write_text(json.dumps({
        "comment": "Pass to training/evaluate_golden_cctv.py --training-manifest. Groups used by v2 or v3 for training.",
        "video_ids": train_groups, "session_ids": [], "near_duplicate_groups": train_groups,
    }, indent=2) + "\n", encoding="utf-8")
    for record in records:
        record.pop("source_path", None)
        record["boxes"] = len(record["labels"])
        record["box_areas"] = [round(a, 6) for a in box_areas(record["labels"])]
        record.pop("labels", None)
    manifest = {
        "schema_version": "1.0", "seed": SEED, "base_manifest_seed": v2.get("seed"), "classes": ["knife"],
        "split_decided_by": dict(decided), "test_near_copies_dropped": dropped,
        "failed_downloads": {"open-images-v7-train": oi_failed, "coco-2017": coco_failed}, "summary": summary,
        "licenses": {s: LICENSES[s] for s in sorted({r["source"] for r in records})},
        "records": sorted(records, key=lambda r: (r["split"], r["source"], r["source_name"])),
    }
    (args.output / "split_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    attribution = ["# Data sources and licences for knife-v3", ""]
    attribution += [f"- **{source}**: {text}" for source, text in manifest["licenses"].items()]
    attribution += ["", "CC BY-SA 4.0 sources require attribution and may require sharing adapted material under the "
                    "same licence. Check whether that applies to trained weights before shipping them commercially."]
    (args.output / "ATTRIBUTION.md").write_text("\n".join(attribution) + "\n", encoding="utf-8")
    print(json.dumps({"status": "READY", "output": str(output), "summary": summary}, ensure_ascii=False, indent=1))
    return 0 if all(summary[s]["images"] for s in ("train", "val", "test")) else 2


if __name__ == "__main__":
    sys.exit(main())

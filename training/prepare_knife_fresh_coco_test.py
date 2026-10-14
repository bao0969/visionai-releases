"""Prepare a new COCO-only knife holdout, without model-driven selection.

Use official instances_val2017.json and locally downloaded COCO val2017 images.
Exclude prior development/training/test groups, SHA copies and dHash <=2 copies.
Every remaining knife image is selected; seeded confuser negatives are bounded.
This tests public COCO generalization, not CCTV or all pretraining independence.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
from collections import Counter, defaultdict
from pathlib import Path

from training.evaluate_knife_ensemble import digest
from training.prepare_knife_public_pilot import validate_labels
from training.prepare_knife_v2_dataset import difference_hash
from training.prepare_knife_v3_dataset import COCO_CONFUSERS, yolo_line

SEED = "visionai-fresh-coco-knife-20261014"


def prepare(annotations: Path, images: Path, development: Path, output: Path,
            max_negatives: int = 400) -> dict:
    from PIL import Image

    if output.exists() or max_negatives < 100:
        raise ValueError("preserve existing outputs and request >=100 negatives")
    development_path = development / "split_manifest.json"
    prior = json.loads(development_path.read_text(encoding="utf-8"))["records"]
    protected_sha = {r["sha256"] for r in prior}
    protected_dhash = {int(r["dhash"], 16) for r in prior if r.get("dhash")}
    protected_sha.update(r["parent_sha256"] for r in prior if r.get("parent_sha256"))
    protected_dhash.update(int(r["parent_dhash"], 16) for r in prior if r.get("parent_dhash"))
    protected_groups = {r["group"] for r in prior}
    protected_names = {r.get("source_name") for r in prior if r.get("source") == "coco-2017"}
    # Missing protected hashes would make a fresh-test claim incomplete.
    if any(not r.get("dhash") for r in prior):
        raise ValueError("every protected record needs a verified dHash")
    source = json.loads(annotations.read_text(encoding="utf-8"))
    if {c["id"]: c["name"] for c in source["categories"]}.get(49) != "knife":
        raise ValueError("official COCO category 49 must be knife")
    boxes, confusers, crowded = defaultdict(list), defaultdict(set), set()
    for annotation in source["annotations"]:
        image_id, category = annotation["image_id"], annotation["category_id"]
        if category == 49:
            if annotation.get("iscrowd"):
                crowded.add(image_id)
            else:
                boxes[image_id].append(annotation["bbox"])
        elif category in COCO_CONFUSERS:
            confusers[image_id].add(COCO_CONFUSERS[category])
    ordered = sorted(source["images"], key=lambda r: hashlib.sha256((SEED + str(r["id"])).encode()).hexdigest())
    selected, excluded, negatives = [], Counter(), 0
    for meta in ordered:
        image_id = meta["id"]
        positive = bool(boxes[image_id])
        if image_id in crowded or (not positive and not confusers[image_id]):
            continue
        if not positive and negatives >= max_negatives:
            continue
        group = f"coco:{image_id}"
        if group in protected_groups or f"val2017/{meta['file_name']}" in protected_names:
            excluded["prior_source_image_or_group"] += 1
            continue
        image_path = (images / meta["file_name"]).resolve()
        if not image_path.is_relative_to(images.resolve()) or not image_path.is_file():
            raise ValueError("official local source image missing or outside root")
        with Image.open(image_path) as image:
            if image.size != (meta["width"], meta["height"]):
                raise ValueError("source image dimensions differ from official annotations")
        sha = digest(image_path)
        dhash = difference_hash(image_path)
        if sha in protected_sha or group in protected_groups:
            excluded["exact_sha_or_group"] += 1
            continue
        if any((int(dhash, 16) ^ other).bit_count() <= 2 for other in protected_dhash):
            excluded["near_copy"] += 1
            continue
        lines = []
        for x, y, w, h in boxes[image_id]:
            if w <= 0 or h <= 0 or x < 0 or y < 0 or x + w > meta["width"] + 1e-5 or y + h > meta["height"] + 1e-5:
                raise ValueError("official box geometry invalid; do not silently change holdout")
            lines.append(yolo_line(x / meta["width"], y / meta["height"],
                                   (x + w) / meta["width"], (y + h) / meta["height"]))
        label_text = "\n".join(lines) + ("\n" if lines else "")
        validate_labels(label_text, len(lines))
        selected.append((image_path, label_text, {"image": f"images/test/{meta['file_name']}",
            "label": f"labels/test/{image_path.stem}.txt", "split": "test", "source": "coco-2017",
            "source_name": f"val2017/{meta['file_name']}", "group": group, "sha256": sha, "dhash": dhash,
            "boxes": len(lines), "kind": "fresh_coco", "negative_objects": sorted(confusers[image_id]) if not positive else [],
            "coco_image_id": image_id, "license_id": meta["license"], "flickr_url": meta.get("flickr_url")}))
        negatives += int(not positive)
        protected_sha.add(sha)
        protected_dhash.add(int(dhash, 16))
    positives = sum(r[2]["boxes"] > 0 for r in selected)
    if positives < 20 or negatives < 100:
        raise ValueError("insufficient fresh public holdout")
    output.mkdir(parents=True)
    (output / "images/test").mkdir(parents=True)
    (output / "labels/test").mkdir(parents=True)
    for path, label_text, record in selected:
        shutil.copyfile(path, output / record["image"])
        (output / record["label"]).write_text(label_text, encoding="utf-8")
    manifest = {"records": [r[2] for r in selected], "protected_records": prior,
                "development_manifest_sha256": digest(development_path),
                "protected_manifest_sha256": digest(development_path),
                "annotations_sha256": digest(annotations), "seed": SEED, "excluded": dict(excluded),
                "builder_sha256": digest(Path(__file__)),
                "positives": positives, "negatives": negatives, "selection_uses_predictions": False,
                "source": "https://cocodataset.org/#download", "licenses": source["licenses"],
                "note": "New knife-evaluation holdout; generic pretrained COCO model selection and non-knife studies may have used COCO val2017. Not CCTV accuracy."}
    (output / "split_manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    return {k: manifest[k] for k in ("positives", "negatives", "excluded", "selection_uses_predictions")}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--annotations", type=Path, required=True)
    parser.add_argument("--images", type=Path, required=True)
    parser.add_argument("--development", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--max-negatives", type=int, default=400)
    args = parser.parse_args()
    print(json.dumps(prepare(args.annotations, args.images, args.development, args.output, args.max_negatives)))


if __name__ == "__main__":
    main()

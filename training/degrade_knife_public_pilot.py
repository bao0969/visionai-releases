"""Create training-only context crops/JPEG degradation; validation stays native.

Derived images are not new independent examples. Labels come only from audited
source annotations; no camera capture, synthetic blade or model pseudo label.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
import shutil
from pathlib import Path

from training.prepare_knife_public_pilot import source_path, validate_labels
from training.prepare_knife_v2_dataset import difference_hash


def crop_labels(lines: list[list[float]], width: int, height: int,
                crop: tuple[int, int, int, int]) -> list[list[float]]:
    x0, y0, cw, ch = crop
    result = []
    for x, y, w, h in lines:
        x1, y1 = max(x0, (x - w / 2) * width), max(y0, (y - h / 2) * height)
        x2, y2 = min(x0 + cw, (x + w / 2) * width), min(y0 + ch, (y + h / 2) * height)
        if x2 - x1 < 1 or y2 - y1 < 1:
            continue
        result.append([((x1 + x2) / 2 - x0) / cw, ((y1 + y2) / 2 - y0) / ch,
                       (x2 - x1) / cw, (y2 - y1) / ch])
    return result


def safe_crop(lines: list[list[float]], width: int, height: int,
              crop: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    """Fall back to full context if a known knife becomes an ambiguous sliver.

    Do not simply drop its label: a surviving blade could otherwise be taught
    as background. Fully excluded objects have no pixels in the crop.
    """
    x0, y0, cw, ch = crop
    for x, y, w, h in lines:
        kept_w = min(x0 + cw, (x + w / 2) * width) - max(x0, (x - w / 2) * width)
        kept_h = min(y0 + ch, (y + h / 2) * height) - max(y0, (y - h / 2) * height)
        if kept_w <= 0 or kept_h <= 0:
            continue
        fraction = kept_w * kept_h / (w * width * h * height)
        if fraction < 0.5 or (fraction < 0.999 and min(kept_w, kept_h) < 12):
            return (0, 0, width, height)
    return crop


def make_dataset(source: Path, output: Path, protected_manifest: Path) -> dict:
    import cv2
    import numpy as np

    cv2.setNumThreads(1)
    if output.exists():
        raise ValueError("output exists; choose a new dataset directory")
    manifest = json.loads((source / "split_manifest.json").read_text(encoding="utf-8"))
    if manifest.get("private_camera_images_used") != 0 or manifest.get("synthetic_images_used") != 0:
        raise ValueError("expected the audited public-only pilot")
    protected = json.loads(protected_manifest.read_text(encoding="utf-8"))["records"]
    protected_hashes = [int(r["dhash"], 16) for r in protected if r["split"] in ("val", "test")]
    protected_digest = hashlib.sha256(protected_manifest.read_bytes()).hexdigest()
    output.mkdir(parents=True)
    result = {**manifest, "records": [], "augmentation": {
        "type": "training-only context crops, downsample, blur and JPEG",
        "synthetic_blades": False, "validation_transformed": False,
        "independent_source_images": len(manifest["records"]),
        "partial_knife_crop_fallbacks": 0,
        "protected_manifest_sha256": protected_digest, "derived_near_copies_excluded": 0}}
    for row in manifest["records"]:
        if row["split"] != "train":
            for key in ("image", "label"):
                target = output / row[key]
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source_path(source, row[key]), target)
            result["records"].append(row)
            continue
        original = source_path(source, row["image"])
        data = original.read_bytes()
        if hashlib.sha256(data).hexdigest() != row["sha256"]:
            raise ValueError("source image changed")
        labels = source_path(source, row["label"]).read_text()
        validate_labels(labels, row["boxes"])
        boxes = [list(map(float, line.split()[1:])) for line in labels.splitlines() if line.strip()]
        frame = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if frame is None:
            raise ValueError("source image cannot be decoded")
        height, width = frame.shape[:2]
        rng = random.Random(row["sha256"] + ":context-jpeg-v1")
        crop = (0, 0, width, height)
        # The probability of a crop/degradation is class-independent. A positive
        # crop preserves its annotated object; negatives receive random context.
        if rng.random() < 0.5:
            if boxes:
                x, y, w, h = rng.choice(boxes)
                side = max(96, int(max(w * width, h * height) * rng.uniform(2.0, 4.0)))
                center_x, center_y = x * width, y * height
            else:
                side = max(96, int(max(width, height) * rng.uniform(0.35, 0.85)))
                center_x, center_y = rng.uniform(0.2, 0.8) * width, rng.uniform(0.2, 0.8) * height
            cw, ch = min(width, side), min(height, side)
            x0 = max(0, min(width - cw, int(center_x - cw / 2)))
            y0 = max(0, min(height - ch, int(center_y - ch / 2)))
            crop = (x0, y0, cw, ch)
        checked_crop = safe_crop(boxes, width, height, crop)
        result["augmentation"]["partial_knife_crop_fallbacks"] += int(checked_crop != crop)
        crop = checked_crop
        transformed = crop_labels(boxes, width, height, crop)
        if boxes and not transformed:
            raise ValueError("crop lost all positive objects; do not teach them as background")
        x0, y0, cw, ch = crop
        frame = frame[y0:y0 + ch, x0:x0 + cw]
        scale = rng.uniform(0.65, 1.0)
        small = cv2.resize(frame, (max(2, int(cw * scale)), max(2, int(ch * scale))))
        frame = cv2.resize(small, (cw, ch))
        if rng.random() < 0.5:
            frame = cv2.GaussianBlur(frame, (3, 3), 0)
        jpeg_quality = rng.randint(45, 90)
        ok, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, jpeg_quality])
        if not ok:
            raise ValueError("JPEG encoding failed")
        stem = "aug-" + row["sha256"][:20]
        image_path, label_path = f"images/train/{stem}.jpg", f"labels/train/{stem}.txt"
        for relative in (image_path, label_path):
            (output / relative).parent.mkdir(parents=True, exist_ok=True)
        # Use exactly the same dHash convention as the source audit/evaluator.
        # Check the JPEG bytes through that function before accepting the row.
        (output / image_path).write_bytes(encoded.tobytes())
        dhash = difference_hash(output / image_path)
        if dhash is None:
            raise ValueError("derived image hashing failed")
        if any((int(dhash, 16) ^ other).bit_count() <= 2 for other in protected_hashes):
            (output / image_path).unlink()
            result["augmentation"]["derived_near_copies_excluded"] += 1
            continue
        text = "\n".join("0 " + " ".join(f"{v:.8f}" for v in box) for box in transformed)
        validate_labels(text, len(transformed))
        (output / label_path).write_text(text, encoding="utf-8")
        result["records"].append({**row, "image": image_path, "label": label_path,
            "parent_sha256": row["sha256"], "parent_dhash": row["dhash"],
            "sha256": hashlib.sha256(encoded.tobytes()).hexdigest(), "dhash": dhash,
            "boxes": len(transformed), "box_areas": [b[2] * b[3] for b in transformed],
            "transform": {"crop_xywh": crop, "downsample": scale, "jpeg_quality": jpeg_quality}})
    result["summary"]["train"] = {"images": sum(r["split"] == "train" for r in result["records"]),
        "positive_images": sum(r["split"] == "train" and r["boxes"] > 0 for r in result["records"])}
    (output / "split_manifest.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    (output / "data.yaml").write_text(f"path: {output.resolve().as_posix()}\ntrain: images/train\nval: images/val\nnames:\n  0: knife\n", encoding="utf-8")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--protected-manifest", type=Path, required=True)
    args = parser.parse_args()
    try:
        result = make_dataset(args.source, args.out, args.protected_manifest)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    print(json.dumps({"status": "PUBLIC_TRAIN_DERIVATIVES_CREATED", "augmentation": result["augmentation"],
                      "private_camera_images_used": 0, "validation_transformed": False}))


if __name__ == "__main__":
    main()

#!/usr/bin/env python
"""Compare drop-in replacements for public/models/coco/model.onnx on people and phones.

The dashboard reads two classes from that detector: person (id 0, threshold
0.30, also the box posture falls back to) and cell phone (id 67, threshold
0.22, the `sitting_phone` alert). A candidate must export to the same
[1,3,640,640] -> [1,84,8400] tensor so app/vision-base.ts decodes it unchanged.

Every image goes through the dashboard path: downscaled to 960 px wide when
larger, letterboxed to 640 with fill 114, decoded per class with that class's
allowlist (app/vision-base.ts decodeDetections) and NMS at IoU 0.45.

Data:
- COCO val2017 (not trained on by any of the Ultralytics COCO models): every
  image with a non-crowd cell phone, a seeded sample with people, and a seeded
  sample with neither (phone false-positive base). Images are fetched once.
- OD-WeaponDetection Sohas frames (people holding objects, closer to a camera):
  smartphone boxes, and frames with no phone as negatives.

Operating point: a candidate's threshold is chosen on COCO so that its false
person/phone rate on the negatives matches the current model at the app's
threshold; Sohas is then scored at that threshold.

    python training/evaluate_coco_candidates.py --coco-annotations datasets/external/coco/annotations \\
        --coco-images datasets/external/coco/val2017 --sohas-dir <od_weapon_detection> \\
        --model current=public/models/coco/model.onnx --model yolo11n=yolo11n.onnx --out report.json
"""
from __future__ import annotations

import argparse
import json
import random
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

PERSON, PHONE = 0, 67
APP_THRESHOLD = {PERSON: 0.35, PHONE: 0.45}
DASHBOARD_MAX_WIDTH = 960
SIZE = 640
NMS_IOU = 0.45
FLOOR = 0.05
SOHAS_SUBDIR = Path("Weapons and similar handled objects/Sohas_weapon-Detection-YOLOv5/obj_train_data")
SOHAS_PHONE = 1
SWEEP = [round(0.05 * i, 2) for i in range(2, 15)]


def iou(a, b) -> float:
    x1, y1, x2, y2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def nms(candidates: list[tuple[list[float], float]], threshold: float = NMS_IOU, limit: int = 40):
    kept: list[tuple[list[float], float]] = []
    for box, score in sorted(candidates, key=lambda c: -c[1]):
        if all(iou(box, other) <= threshold for other, _ in kept):
            kept.append((box, score))
        if len(kept) >= limit:
            break
    return kept


def dashboard_frame(bgr):
    import cv2
    h, w = bgr.shape[:2]
    if w > DASHBOARD_MAX_WIDTH:
        bgr = cv2.resize(bgr, (DASHBOARD_MAX_WIDTH, round(h * DASHBOARD_MAX_WIDTH / w)), interpolation=cv2.INTER_AREA)
    return bgr


def infer(session, bgr) -> dict[int, list[tuple[list[float], float]]]:
    """Per-class detections above FLOOR, in the coordinates of `bgr`."""
    import cv2
    h, w = bgr.shape[:2]
    scale = min(SIZE / w, SIZE / h)
    dw, dh = round(w * scale), round(h * scale)
    px, py = (SIZE - dw) // 2, (SIZE - dh) // 2
    canvas = np.full((SIZE, SIZE, 3), 114, np.uint8)
    canvas[py:py + dh, px:px + dw] = cv2.resize(bgr, (dw, dh), interpolation=cv2.INTER_LINEAR)
    x = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).transpose(2, 0, 1)[None].astype(np.float32) / 255.0
    out = session.run(None, {session.get_inputs()[0].name: x})[0][0]
    if out.shape[0] != 84:
        out = out.T
    result = {}
    for cls in (PERSON, PHONE):
        scores = out[4 + cls]
        keep = np.nonzero(scores >= FLOOR)[0]
        cands = []
        for i in keep:
            cx, cy, bw, bh = (float(v) for v in out[:4, i])
            x1, y1 = max(0.0, (cx - bw / 2 - px) / scale), max(0.0, (cy - bh / 2 - py) / scale)
            x2, y2 = min(float(w), (cx + bw / 2 - px) / scale), min(float(h), (cy + bh / 2 - py) / scale)
            if x2 > x1 and y2 > y1:
                cands.append(([x1, y1, x2, y2], float(scores[i])))
        result[cls] = nms(cands)
    return result


def score(samples, preds, cls: int, threshold: float, min_area: float = 0.0):
    """Recall over ground-truth boxes (IoU 0.5), and the share of images without the class that get a box."""
    found = total = neg_images = neg_with_box = false_boxes = 0
    for sample, pred in zip(samples, preds, strict=True):
        dets = [d for d in pred[cls] if d[1] >= threshold]
        truth = [b for b in sample["truth"].get(cls, []) if (b[2] - b[0]) * (b[3] - b[1]) >= min_area * sample["area"]]
        ignored = [b for b in sample["truth"].get(cls, []) if b not in truth] + sample.get("crowd", {}).get(cls, [])
        used = set()
        for box in truth:
            total += 1
            best, index = 0.5, -1
            for i, (d, _) in enumerate(dets):
                if i not in used and iou(box, d) >= best:
                    best, index = iou(box, d), i
            if index >= 0:
                used.add(index)
                found += 1
        unmatched = [d for i, (d, _) in enumerate(dets) if i not in used and not any(iou(d, g) >= 0.5 for g in ignored)]
        false_boxes += len(unmatched)
        if not sample["truth"].get(cls):
            neg_images += 1
            neg_with_box += bool(dets)
    return {"recall": round(found / total, 4) if total else None, "boxes": total,
            "false_boxes_per_image": round(false_boxes / max(1, len(samples)), 4),
            "negative_images_with_box": round(neg_with_box / neg_images, 4) if neg_images else None,
            "negative_images": neg_images}


def coco_samples(annotations: Path, images: Path, seed: str, people: int, neither: int, workers: int):
    import requests
    data = json.loads((annotations / "instances_val2017.json").read_text(encoding="utf-8"))
    by_image: dict[int, list[dict]] = {}
    for a in data["annotations"]:
        by_image.setdefault(a["image_id"], []).append(a)
    info = {im["id"]: im for im in data["images"]}
    phone_ids = sorted(i for i, anns in by_image.items() if any(a["category_id"] == 77 for a in anns))
    person_ids = sorted(i for i, anns in by_image.items()
                        if i not in phone_ids and any(a["category_id"] == 1 for a in anns))
    other_ids = sorted(i for i in info if not any(a["category_id"] in (1, 77) for a in by_image.get(i, [])))
    rng = random.Random(seed)
    chosen = phone_ids + rng.sample(person_ids, min(people, len(person_ids))) + rng.sample(other_ids, min(neither, len(other_ids)))

    def fetch(image_id):
        name = info[image_id]["file_name"]
        path = images / name
        if not path.is_file():
            path.parent.mkdir(parents=True, exist_ok=True)
            r = requests.get(f"http://images.cocodataset.org/val2017/{name}", timeout=60)
            r.raise_for_status()
            path.write_bytes(r.content)
        return path

    with ThreadPoolExecutor(max_workers=workers) as pool:
        paths = list(pool.map(fetch, chosen))
    samples = []
    for image_id, path in zip(chosen, paths, strict=True):
        im = info[image_id]
        factor = min(1.0, DASHBOARD_MAX_WIDTH / im["width"])
        truth, crowd = {PERSON: [], PHONE: []}, {PERSON: [], PHONE: []}
        for a in by_image.get(image_id, []):
            cls = {1: PERSON, 77: PHONE}.get(a["category_id"])
            if cls is None:
                continue
            x, y, w, h = (v * factor for v in a["bbox"])
            (crowd if a.get("iscrowd") else truth)[cls].append([x, y, x + w, y + h])
        samples.append({"path": str(path), "truth": truth, "crowd": crowd,
                        "area": im["width"] * im["height"] * factor * factor, "set": "coco"})
    return samples


def sohas_samples(root: Path, limit: int, seed: str):
    import cv2
    base = root / SOHAS_SUBDIR
    items = []
    for split in ("train", "test"):
        for label in sorted((base / "labels" / split).glob("*.txt")):
            image = next((base / "images" / split / f"{label.stem}{ext}" for ext in (".jpg", ".png", ".jpeg")
                          if (base / "images" / split / f"{label.stem}{ext}").is_file()), None)
            if image is not None:
                items.append((image, label))
    rng = random.Random(seed)
    rng.shuffle(items)
    samples = []
    for image, label in items[:limit]:
        bgr = cv2.imread(str(image))
        if bgr is None:
            continue
        h, w = dashboard_frame(bgr).shape[:2]
        phones = []
        for line in label.read_text(encoding="utf-8", errors="replace").splitlines():
            parts = line.split()
            if len(parts) == 5 and int(float(parts[0])) == SOHAS_PHONE:
                cx, cy, bw, bh = (float(v) for v in parts[1:])
                phones.append([(cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h])
        samples.append({"path": str(image), "truth": {PHONE: phones}, "crowd": {}, "area": w * h, "set": "sohas"})
    return samples


def run_all(model: Path, samples, workers: int):
    import cv2
    import onnxruntime as ort
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
    with ThreadPoolExecutor(max_workers=workers) as pool:
        return list(pool.map(lambda s: infer(session, dashboard_frame(cv2.imread(s["path"]))), samples))


def matched_threshold(samples, preds, cls, target_rate):
    """Lowest swept threshold whose negative-image box rate is within the current model's."""
    for t in SWEEP:
        rate = score(samples, preds, cls, t)["negative_images_with_box"]
        if rate is not None and rate <= target_rate + 1e-9:
            return t
    return SWEEP[-1]


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--coco-annotations", type=Path, required=True)
    parser.add_argument("--coco-images", type=Path, required=True)
    parser.add_argument("--sohas-dir", type=Path, default=None)
    parser.add_argument("--model", action="append", required=True, help="name=path.onnx; the first is the baseline")
    parser.add_argument("--people", type=int, default=600)
    parser.add_argument("--neither", type=int, default=400)
    parser.add_argument("--sohas-limit", type=int, default=1500)
    parser.add_argument("--seed", default="visionai-coco-candidates")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)

    coco = coco_samples(args.coco_annotations, args.coco_images, args.seed, args.people, args.neither, 16)
    sohas = sohas_samples(args.sohas_dir, args.sohas_limit, args.seed) if args.sohas_dir else []
    models = [item.split("=", 1) for item in args.model]
    report = {"coco_images": len(coco), "sohas_images": len(sohas), "app_thresholds": APP_THRESHOLD, "models": {}}
    baseline_rates = None
    for name, path in models:
        coco_preds = run_all(Path(path), coco, args.workers)
        sohas_preds = run_all(Path(path), sohas, args.workers) if sohas else []
        if baseline_rates is None:
            baseline_rates = {cls: score(coco, coco_preds, cls, APP_THRESHOLD[cls])["negative_images_with_box"]
                              for cls in (PERSON, PHONE)}
        chosen = {cls: matched_threshold(coco, coco_preds, cls, baseline_rates[cls]) for cls in (PERSON, PHONE)}
        entry = {}
        for label, thresholds in (("at_app_thresholds", APP_THRESHOLD), ("at_matched_false_rate", chosen)):
            entry[label] = {
                "thresholds": thresholds,
                "coco_person": score(coco, coco_preds, PERSON, thresholds[PERSON]),
                "coco_person_medium_large": score(coco, coco_preds, PERSON, thresholds[PERSON], min_area=0.01),
                "coco_phone": score(coco, coco_preds, PHONE, thresholds[PHONE]),
                "sohas_phone": score(sohas, sohas_preds, PHONE, thresholds[PHONE]) if sohas else None,
            }
        entry["phone_sweep_coco"] = {t: score(coco, coco_preds, PHONE, t)["recall"] for t in SWEEP}
        report["models"][name] = entry
        print(json.dumps({name: entry["at_matched_false_rate"]}, indent=1), flush=True)
    args.out.write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())

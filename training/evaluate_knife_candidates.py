#!/usr/bin/env python
"""Score knife ONNX models side by side, through the production pipeline.

Every model is run exactly as the dashboard runs the knife worker:

- the frame is first scaled to 960 px wide (only if wider), as the dashboard does;
- letterboxed to the model's square input with grey 0x72 padding, centred,
  `Math.round` draw size and `Math.floor` padding (app/vision-base.ts);
- RGB / 255, planar NCHW float32 (pixelsToTensor);
- the raw [1, 4 + classes, N] output decoded with a score floor, boxes mapped
  back with the letterbox geometry (decodeDetections);
- production NMS: top 240 by score, at most 40 kept, a box is suppressed when
  its intersection over the *smaller* box exceeds 0.45 (nonMaxSuppression).

The score floor is low (0.10) so one pass can be swept over thresholds.

Usage:

    # 1. pick the candidate's threshold on VAL, never on test
    python training/evaluate_knife_candidates.py --dataset datasets/yolo-knife-v2 --split val \
        --model knife-v1=public/models/knife/model.onnx --model knife-v2=runs/knife-v2/knife-v2.onnx \
        --baseline knife-v1 --candidate knife-v2 --out reports/knife-v2-val.json

    # 2. report TEST once, at the thresholds fixed in step 1
    python training/evaluate_knife_candidates.py --dataset datasets/yolo-knife-v2 --split test \
        --model knife-v1=... --model knife-v2=... --baseline knife-v1 --candidate knife-v2 \
        --threshold knife-v1=0.45 --threshold knife-v2=<from val> --out reports/knife-v2-test.json

Statuses: COMPARED (both models scored, no leakage found), LEAKED (a test
group or near-duplicate image is also in train/val - numbers are not
evidence), DATA_GAP (a slice the gate needs is empty). None of these is a
deployment-camera benchmark: that still needs datasets/golden-cctv.
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

MANIFEST = Path(__file__).resolve().parents[1] / "public" / "models" / "manifest.json"
# knife-v1's threshold. Only a fallback for a checkout without the manifest:
# reports compare against what production actually runs (production_threshold()).
LEGACY_PRODUCTION_THRESHOLD = 0.45
FLOOR = 0.10
SWEEP = [round(0.10 + 0.05 * i, 2) for i in range(17)]  # 0.10 .. 0.90
DASHBOARD_MAX_WIDTH = 960
LETTERBOX_FILL = 0x72
NMS_OVERLAP = 0.45
NMS_TOP = 240
NMS_MAX = 40
SIZE_BUCKETS = (("tiny <0.5%", 0.0, 0.005), ("small 0.5-2%", 0.005, 0.02), ("large >=2%", 0.02, 1.01))


def production_threshold(manifest_path: Path = MANIFEST) -> float:
    """The knife threshold the dashboard runs, from the shipped model manifest.

    This used to be a constant 0.45 (knife-v1's). Since knife-v2 shipped at 0.20,
    every `at_production_threshold` figure described a threshold production did
    not use, and the baseline the val gate matched was the wrong one.
    """
    try:
        value = json.loads(manifest_path.read_text(encoding="utf-8"))["knife"]["threshold"]
    except (OSError, KeyError, TypeError, ValueError):
        return LEGACY_PRODUCTION_THRESHOLD
    return float(value) if isinstance(value, (int, float)) and 0 < value < 1 else LEGACY_PRODUCTION_THRESHOLD


# --------------------------------------------------------------------------- #
# Production-parity inference
# --------------------------------------------------------------------------- #

def letterbox_geometry(size: int, width: int, height: int) -> tuple[float, int, int, int, int]:
    scale = min(size / width, size / height)
    draw_w, draw_h = round(width * scale), round(height * scale)
    return scale, draw_w, draw_h, (size - draw_w) // 2, (size - draw_h) // 2


def overlap_smaller(a, b) -> float:
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    smaller = min(max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1]), max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1]))
    return inter / smaller if smaller > 0 else 0.0


def iou(a, b) -> float:
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def production_nms(candidates: list[tuple[list[float], float]]) -> list[tuple[list[float], float]]:
    kept: list[tuple[list[float], float]] = []
    for box, score in sorted(candidates, key=lambda c: -c[1])[:NMS_TOP]:
        if len(kept) >= NMS_MAX:
            break
        if any(overlap_smaller(k[0], box) > NMS_OVERLAP for k in kept):
            continue
        kept.append((box, score))
    return kept


def decode(output, scale: float, pad_x: int, pad_y: int, width: int, height: int,
           num_classes: int = 1, floor: float = FLOOR) -> list[tuple[list[float], float]]:
    """decodeDetections() for a [1, 4+C, N] (channel-first) or [1, N, 4+C] tensor."""
    import numpy as np
    out = np.asarray(output)
    if out.ndim != 3:
        return []
    data = out[0]
    if data.shape[0] != num_classes + 4:  # channel-last export
        data = data.T
    scores = data[4:4 + num_classes].max(axis=0)
    keep = np.nonzero(scores >= floor)[0]
    candidates = []
    for index in keep:
        cx, cy, w, h = (float(v) for v in data[:4, index])
        x1 = max(0.0, (cx - w / 2 - pad_x) / scale)
        y1 = max(0.0, (cy - h / 2 - pad_y) / scale)
        x2 = min(float(width), (cx + w / 2 - pad_x) / scale)
        y2 = min(float(height), (cy + h / 2 - pad_y) / scale)
        if x2 > x1 and y2 > y1:
            candidates.append(([x1, y1, x2, y2], float(scores[index])))
    return production_nms(candidates)


def dashboard_frame(path: Path):
    import cv2
    bgr = cv2.imread(str(path))
    if bgr is None:
        return None
    height, width = bgr.shape[:2]
    if width > DASHBOARD_MAX_WIDTH:
        bgr = cv2.resize(bgr, (DASHBOARD_MAX_WIDTH, round(height * DASHBOARD_MAX_WIDTH / width)),
                         interpolation=cv2.INTER_AREA)
    return bgr


def run_model(session, bgr, size: int):
    import cv2
    import numpy as np
    height, width = bgr.shape[:2]
    scale, draw_w, draw_h, pad_x, pad_y = letterbox_geometry(size, width, height)
    canvas = np.full((size, size, 3), LETTERBOX_FILL, dtype=np.uint8)
    canvas[pad_y:pad_y + draw_h, pad_x:pad_x + draw_w] = cv2.resize(bgr, (draw_w, draw_h), interpolation=cv2.INTER_LINEAR)
    rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    tensor = np.ascontiguousarray(np.transpose(rgb, (2, 0, 1))[None])
    output = session.run(None, {session.get_inputs()[0].name: tensor})[0]
    return decode(output, scale, pad_x, pad_y, width, height)


def model_input_size(session) -> int:
    shape = session.get_inputs()[0].shape
    size = shape[-1]
    return int(size) if isinstance(size, int) else 512


# --------------------------------------------------------------------------- #
# Scoring
# --------------------------------------------------------------------------- #

def match(truth: list[list[float]], predictions: list[tuple[list[float], float]], threshold: float,
          iou_threshold: float) -> tuple[list[bool], int]:
    """Greedy one-to-one matching by score. Returns (truth matched flags, false positives)."""
    matched = [False] * len(truth)
    false_positives = 0
    for box, score in sorted(predictions, key=lambda p: -p[1]):
        if score < threshold:
            continue
        best, best_index = 0.0, -1
        for index, gt in enumerate(truth):
            if matched[index]:
                continue
            value = iou(box, gt)
            if value > best:
                best, best_index = value, index
        if best_index >= 0 and best >= iou_threshold:
            matched[best_index] = True
        else:
            false_positives += 1
    return matched, false_positives


def bucket_of(area: float) -> str:
    for name, low, high in SIZE_BUCKETS:
        if low <= area < high:
            return name
    return SIZE_BUCKETS[-1][0]


def _ratio(numerator: int, denominator: int):
    return round(numerator / denominator, 4) if denominator else None


def score_samples(samples: list[dict], threshold: float, iou_threshold: float = 0.5) -> dict:
    """samples: {kind, negative_objects, truth: [[x1..y2]], areas: [frac], predictions: [(box, score)]}"""
    tp = fp = fn = 0
    pos_images = pos_hit = neg_images = neg_fp = 0
    by_kind = defaultdict(lambda: {"positive_images": 0, "found": 0, "negative_images": 0, "with_false_knife": 0})
    by_size = defaultdict(lambda: {"knives": 0, "found": 0})
    by_object = defaultdict(lambda: {"images": 0, "with_false_knife": 0})
    for sample in samples:
        matched, false_positives = match(sample["truth"], sample["predictions"], threshold, iou_threshold)
        tp += sum(matched)
        fn += len(matched) - sum(matched)
        fp += false_positives
        kind = by_kind[sample["kind"]]
        if sample["truth"]:
            pos_images += 1
            kind["positive_images"] += 1
            if any(matched):
                pos_hit += 1
                kind["found"] += 1
            for flag, area in zip(matched, sample["areas"], strict=True):
                bucket = by_size[bucket_of(area)]
                bucket["knives"] += 1
                bucket["found"] += int(flag)
        else:
            neg_images += 1
            kind["negative_images"] += 1
            raised = false_positives > 0
            neg_fp += int(raised)
            kind["with_false_knife"] += int(raised)
            for name in sample["negative_objects"] or ["none"]:
                by_object[name]["images"] += 1
                by_object[name]["with_false_knife"] += int(raised)
    return {
        "threshold": threshold, "iou": iou_threshold,
        "boxes": {"tp": tp, "fp": fp, "fn": fn, "precision": _ratio(tp, tp + fp), "recall": _ratio(tp, tp + fn)},
        "knife_images_found": {"found": pos_hit, "of": pos_images, "rate": _ratio(pos_hit, pos_images)},
        "negative_images_with_false_knife": {"count": neg_fp, "of": neg_images, "rate": _ratio(neg_fp, neg_images)},
        "by_kind": {k: {**v, "found_rate": _ratio(v["found"], v["positive_images"]),
                        "false_knife_rate": _ratio(v["with_false_knife"], v["negative_images"])}
                    for k, v in sorted(by_kind.items())},
        "by_knife_size": {k: {**v, "recall": _ratio(v["found"], v["knives"])} for k, v in sorted(by_size.items())},
        "negatives_by_object": {k: {**v, "false_knife_rate": _ratio(v["with_false_knife"], v["images"])}
                                for k, v in sorted(by_object.items())},
    }


MIN_SELECTABLE_THRESHOLD = 0.20  # below this the worker would hand the engine mostly noise


def choose_threshold(samples: list[dict], max_negative_rate: float) -> float:
    """Lowest swept threshold (>= 0.20) whose false-knife image rate on negatives is within the target."""
    for threshold in (t for t in SWEEP if t >= MIN_SELECTABLE_THRESHOLD):
        rate = score_samples(samples, threshold)["negative_images_with_false_knife"]["rate"]
        if rate is not None and rate <= max_negative_rate:
            return threshold
    return SWEEP[-1]


# --------------------------------------------------------------------------- #
# Leakage
# --------------------------------------------------------------------------- #

COPY_MAX_DISTANCE = 2      # a re-encoded or resized copy: leakage
SIMILAR_MAX_DISTANCE = 6   # evaluate_golden_cctv.py's threshold: reported, see below


def leakage_check(manifest: dict, split: str) -> dict:
    """Group overlap, byte-identical files and dHash copies (<= 2 bits) are leakage.

    Pairs at 3-6 bits are counted as `similar_frames` and do not change the
    status: on people-in-front-of-a-plain-wall frames a 64-bit dHash puts
    different recordings within 6 bits of each other, so treating them as
    copies would mark every held-out lab frame as leaked.
    """
    records = manifest["records"]
    held = [r for r in records if r["split"] == split]
    trained = [r for r in records if r["split"] in ("train", "val") and r["split"] != split]
    group_overlap = sorted({r["group"] for r in held} & {r["group"] for r in trained})
    sha_overlap = sorted({r.get("sha256") for r in held} & {r.get("sha256") for r in trained} - {None})
    copies = similar = 0
    if split == "test":
        import numpy as np
        train_hashes = np.array([int(r["dhash"], 16) for r in trained if r.get("dhash")], dtype=np.uint64)
        table = np.array([bin(i).count("1") for i in range(256)], dtype=np.uint8)
        if len(train_hashes):
            for record in held:
                if not record.get("dhash"):
                    continue
                xor = np.bitwise_xor(train_hashes, np.uint64(int(record["dhash"], 16)))
                nearest = int(table[xor.view(np.uint8)].reshape(-1, 8).sum(axis=1).min())
                if nearest <= COPY_MAX_DISTANCE:
                    copies += 1
                elif nearest <= SIMILAR_MAX_DISTANCE:
                    similar += 1
    return {"group_overlap": group_overlap[:20], "group_overlap_count": len(group_overlap),
            "byte_identical_count": len(sha_overlap), "copy_count": copies, "similar_frames": similar,
            "clean": not group_overlap and not sha_overlap and copies == 0}


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #

def load_samples(dataset: Path, split: str) -> list[dict]:
    manifest = json.loads((dataset / "split_manifest.json").read_text(encoding="utf-8"))
    samples = []
    for record in manifest["records"]:
        if record["split"] != split:
            continue
        samples.append({"image": dataset / record["image"], "label": dataset / record["label"],
                        "kind": record["kind"], "negative_objects": record.get("negative_objects", []),
                        "source": record["source"]})
    return samples


def infer_all(model_path: Path, samples: list[dict], workers: int) -> list[list[tuple[list[float], float]]]:
    import onnxruntime as ort
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    session = ort.InferenceSession(str(model_path), options, providers=["CPUExecutionProvider"])
    size = model_input_size(session)

    def one(sample):
        frame = dashboard_frame(sample["image"])
        if frame is None:
            return None
        return run_model(session, frame, size)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        return list(pool.map(one, samples))


def attach_truth(samples: list[dict]) -> None:
    import cv2
    for sample in samples:
        frame = dashboard_frame(sample["image"])
        height, width = (frame.shape[:2] if frame is not None else (0, 0))
        truth, areas = [], []
        for line in sample["label"].read_text(encoding="utf-8").splitlines():
            parts = line.split()
            if len(parts) != 5:
                continue
            cx, cy, bw, bh = map(float, parts[1:])
            truth.append([(cx - bw / 2) * width, (cy - bh / 2) * height, (cx + bw / 2) * width, (cy + bh / 2) * height])
            areas.append(bw * bh)
        sample["truth"], sample["areas"], sample["readable"] = truth, areas, frame is not None
    del cv2


def gate(baseline: dict, candidate: dict) -> dict:
    """The candidate must find more held knives without raising more false knives."""
    def kind_rate(result, kind):
        return (result["by_kind"].get(kind) or {}).get("found_rate")
    checks = {}
    for kind in ("lab", "web"):
        b, c = kind_rate(baseline, kind), kind_rate(candidate, kind)
        checks[f"{kind}_knife_images_found_improves"] = None if b is None or c is None else c > b
    b_oi, c_oi = kind_rate(baseline, "open_images"), kind_rate(candidate, "open_images")
    checks["open_images_recall_within_5_points"] = None if b_oi is None or c_oi is None else c_oi >= b_oi - 0.05
    b_neg = baseline["negative_images_with_false_knife"]["rate"]
    c_neg = candidate["negative_images_with_false_knife"]["rate"]
    checks["false_knife_rate_within_1_point"] = None if b_neg is None or c_neg is None else c_neg <= b_neg + 0.01
    if any(value is None for value in checks.values()):
        verdict = "DATA_GAP"
    elif all(checks.values()):
        verdict = "CANDIDATE_BETTER"
    else:
        verdict = "NOT_BETTER"
    return {"verdict": verdict, "checks": checks}


def write_markdown(path: Path, report: dict) -> None:
    lines = [f"# Knife models on `{report['split']}` ({report['dataset']})", "",
             f"Status: **{report['status']}**. {report['note']}", ""]
    if report.get("gate"):
        lines += [f"Gate: **{report['gate']['verdict']}**", ""]
        lines += [f"- {name}: {value}" for name, value in report["gate"]["checks"].items()] + [""]
    lines += ["| model | threshold | knife images found | lab | web | Open Images | tiny <0.5% | small 0.5-2% | large ≥2% | negatives with a false knife | box P / R |",
              "|---|---|---|---|---|---|---|---|---|---|---|"]
    for name, result in report["models"].items():
        for key in ("at_production_threshold", "at_selected_threshold"):
            r = result.get(key)
            if not r:
                continue
            if key == "at_selected_threshold" and r["threshold"] == result["at_production_threshold"]["threshold"]:
                continue
            kinds = r["by_kind"]
            sizes = r["by_knife_size"]
            def fmt(value):
                return "—" if value is None else f"{value * 100:.1f}%"
            lines.append("| {} | {} | {}/{} ({}) | {} | {} | {} | {} | {} | {} | {}/{} ({}) | {} / {} |".format(
                name, r["threshold"],
                r["knife_images_found"]["found"], r["knife_images_found"]["of"], fmt(r["knife_images_found"]["rate"]),
                fmt((kinds.get("lab") or {}).get("found_rate")), fmt((kinds.get("web") or {}).get("found_rate")),
                fmt((kinds.get("open_images") or {}).get("found_rate")),
                fmt((sizes.get("tiny <0.5%") or {}).get("recall")), fmt((sizes.get("small 0.5-2%") or {}).get("recall")),
                fmt((sizes.get("large >=2%") or {}).get("recall")),
                r["negative_images_with_false_knife"]["count"], r["negative_images_with_false_knife"]["of"],
                fmt(r["negative_images_with_false_knife"]["rate"]),
                fmt(r["boxes"]["precision"]), fmt(r["boxes"]["recall"])))
    lines += ["", "False-knife rate on negatives by object in hand (selected threshold):", ""]
    for name, result in report["models"].items():
        r = result.get("at_selected_threshold") or result["at_production_threshold"]
        parts = [f"{obj} {v['with_false_knife']}/{v['images']}" for obj, v in r["negatives_by_object"].items()]
        lines.append(f"- {name}: " + ", ".join(parts))
    lines += ["", f"Leakage check: {json.dumps(report['leakage'])}", ""]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--split", choices=("val", "test"), required=True)
    parser.add_argument("--model", action="append", required=True, help="name=path/to/model.onnx (repeatable)")
    parser.add_argument("--threshold", action="append", default=[], help="name=value, fixed threshold (use on test)")
    parser.add_argument("--baseline", default=None)
    parser.add_argument("--candidate", default=None)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--production-threshold", type=float, default=None,
                        help="override the knife threshold read from public/models/manifest.json "
                             "(e.g. 0.45 to reproduce a knife-v1-era report)")
    args = parser.parse_args(argv)
    production = args.production_threshold if args.production_threshold is not None else production_threshold()

    models = dict(item.split("=", 1) for item in args.model)
    fixed = {name: float(value) for name, value in (item.split("=", 1) for item in args.threshold)}
    manifest = json.loads((args.dataset / "split_manifest.json").read_text(encoding="utf-8"))
    samples = load_samples(args.dataset, args.split)
    attach_truth(samples)
    samples = [s for s in samples if s["readable"]]
    leakage = leakage_check(manifest, args.split)

    report = {"dataset": str(args.dataset), "split": args.split, "images": len(samples),
              "pipeline": "dashboard parity: 960px max width, letterbox 0x72, NCHW/255, production NMS (IoS>0.45, 240/40)",
              "production_threshold": production, "leakage": leakage, "models": {}}
    for name, path in models.items():
        predictions = infer_all(Path(path), samples, args.workers)
        scored = [{**s, "predictions": p or []} for s, p in zip(samples, predictions, strict=True)]
        result = {"path": path,
                  "at_production_threshold": score_samples(scored, production),
                  "at_production_threshold_iou_0_3": score_samples(scored, production, 0.3),
                  "sweep": [score_samples(scored, t) for t in SWEEP]}
        result["_scored"] = scored
        report["models"][name] = result

    if args.baseline and args.candidate and args.baseline in report["models"] and args.candidate in report["models"]:
        base = report["models"][args.baseline]
        cand = report["models"][args.candidate]
        if args.split == "val":
            target = base["at_production_threshold"]["negative_images_with_false_knife"]["rate"] or 0.0
            chosen = choose_threshold(cand["_scored"], target)
            cand["selected_threshold_rule"] = (f"lowest threshold whose false-knife image rate on val negatives "
                                               f"<= baseline at {production} ({target:.4f})")
            cand["at_selected_threshold"] = score_samples(cand["_scored"], chosen)
            base["at_selected_threshold"] = base["at_production_threshold"]
        else:
            for name, result in report["models"].items():
                threshold = fixed.get(name, production)
                result["at_selected_threshold"] = score_samples(result["_scored"], threshold)
        report["gate"] = gate(base["at_selected_threshold"], cand["at_selected_threshold"])

    for result in report["models"].values():
        result.pop("_scored", None)
    if not leakage["clean"]:
        report["status"] = "LEAKED"
        report["note"] = "Held-out images share a recording or a near-duplicate with training data. Not evidence."
    elif report.get("gate", {}).get("verdict") == "DATA_GAP":
        report["status"] = "DATA_GAP"
        report["note"] = "A slice the gate needs is empty."
    else:
        report["status"] = "COMPARED"
        report["note"] = ("Held out by recording from public datasets. This is NOT a measurement on the deployment "
                          "camera; that needs datasets/golden-cctv and training/evaluate_golden_cctv.py.")
    if args.split == "val":
        report["note"] += " VAL is used to choose the threshold; quote TEST numbers, not these."

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    write_markdown(args.out.with_suffix(".md"), report)
    summary = {name: {"threshold": r.get("at_selected_threshold", r["at_production_threshold"])["threshold"],
                      "knife_images_found": r.get("at_selected_threshold", r["at_production_threshold"])["knife_images_found"],
                      "negatives_false_knife": r.get("at_selected_threshold", r["at_production_threshold"])["negative_images_with_false_knife"]}
               for name, r in report["models"].items()}
    print(json.dumps({"status": report["status"], "gate": report.get("gate"), "summary": summary}, indent=1))
    return 0 if report["status"] == "COMPARED" else 2


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python
"""Does scanning each person's reach crop find more phones than the whole frame?

The dashboard scores the shared COCO model on the whole frame only. On the
office camera's 640x480 sub-stream a phone in a hand is a few dozen pixels,
and the knife detector already gained from person crops (app/knife-regions.ts).
This replays the same question for phones, at the camera's resolution:

- every image is first reduced to 640 px wide, the Imou SD stream;
- `full`: one COCO run on that frame (what production does today);
- `crops-sd`: plus one run per person reach crop cut from that same 640 px
  frame, enlarged at most 1.6x (knife-regions' measured limit);
- `crops-hd`: the same crops cut from the original image (up to 1920 px wide),
  i.e. what the crops would see with IMOU_STREAM_QUALITY=hd.

Boxes from crops are mapped back to the 640 px frame and merged with the
whole-frame boxes by class-wise NMS. Phones are scored at IoU 0.5 against the
ground truth (scaled to 640 px), with the share of phone-free images that get a
phone box as the false rate, swept over thresholds; compare the variants at
equal false rate, not at equal threshold.

    python training/evaluate_phone_crops.py --coco-annotations datasets/external/coco/annotations \\
        --coco-images <coco val2017> --sohas-dir <od_weapon_detection> \\
        --model public/models/coco/model.onnx --out reports/phone-crops.json
"""
from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from evaluate_coco_candidates import (  # noqa: E402
    PERSON, PHONE, SWEEP, coco_samples, infer, nms, score, sohas_samples,
)

SD_WIDTH = 640
HD_MAX_WIDTH = 1920
PERSON_THRESHOLD = 0.30
MAX_UPSCALE = 1.6
MODEL_INPUT = 640
# Same reach region as app/knife-regions.ts: a held object sits around the
# upper body and arms of the person box.
REACH = {"left": 0.45, "right": 0.45, "top": 0.20, "bottom": 0.80}
MAX_CROPS = 3


def reach_crops(people, width, height):
    """Reach regions in frame pixels, grown to the minimum side and merged when they overlap."""
    min_side = round(MODEL_INPUT / MAX_UPSCALE)
    crops = []
    for box, _score in sorted(people, key=lambda item: -item[1])[:MAX_CROPS]:
        x1, y1, x2, y2 = box
        bw, bh = x2 - x1, y2 - y1
        raw = [x1 - bw * REACH["left"], y1 - bh * REACH["top"], x2 + bw * REACH["right"], y1 + bh * REACH["bottom"]]

        def grow(lo, hi, limit):
            side = min(limit, max(hi - lo, min_side))
            start = min(max(0.0, (lo + hi) / 2 - side / 2), limit - side)
            return start, start + side

        cx1, cx2 = grow(raw[0], raw[2], width)
        cy1, cy2 = grow(raw[1], raw[3], height)
        crops.append([cx1, cy1, cx2, cy2])
    return crops


def scan(session, original):
    import cv2
    h0, w0 = original.shape[:2]
    sd = cv2.resize(original, (SD_WIDTH, round(h0 * SD_WIDTH / w0)), interpolation=cv2.INTER_AREA) if w0 != SD_WIDTH else original
    hd = original
    if w0 > HD_MAX_WIDTH:
        hd = cv2.resize(original, (HD_MAX_WIDTH, round(h0 * HD_MAX_WIDTH / w0)), interpolation=cv2.INTER_AREA)
    sh, sw = sd.shape[:2]
    full = infer(session, sd)
    people = [p for p in full[PERSON] if p[1] >= PERSON_THRESHOLD]
    out = {"full": full}
    for name, source in (("crops-sd", sd), ("crops-hd", hd)):
        k = source.shape[1] / sw
        phones = list(full[PHONE])
        for c in reach_crops(people, sw, sh):
            x1, y1, x2, y2 = (round(v * k) for v in c)
            if x2 - x1 < 8 or y2 - y1 < 8:
                continue
            found = infer(session, source[y1:y2, x1:x2])
            for box, s in found[PHONE]:
                phones.append(([(box[0] + x1) / k, (box[1] + y1) / k, (box[2] + x1) / k, (box[3] + y1) / k], s))
        out[name] = {PERSON: full[PERSON], PHONE: nms(phones)}
    return out


def to_sd(samples):
    """Ground truth was scaled for a 960 px dashboard frame; rescale it to 640 px."""
    import cv2
    scaled = []
    for s in samples:
        w = cv2.imread(s["path"]).shape[1]
        factor = SD_WIDTH / min(w, 960)
        truth = {cls: [[v * factor for v in b] for b in boxes] for cls, boxes in s["truth"].items()}
        crowd = {cls: [[v * factor for v in b] for b in boxes] for cls, boxes in s.get("crowd", {}).items()}
        scaled.append({**s, "truth": truth, "crowd": crowd, "area": s["area"] * factor * factor})
    return scaled


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--coco-annotations", type=Path, required=True)
    parser.add_argument("--coco-images", type=Path, required=True)
    parser.add_argument("--sohas-dir", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--sohas-limit", type=int, default=1500)
    parser.add_argument("--seed", default="visionai-coco-candidates")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)

    import cv2
    import onnxruntime as ort
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(str(args.model), options, providers=["CPUExecutionProvider"])

    sets = {
        "coco": to_sd(coco_samples(args.coco_annotations, args.coco_images, args.seed, 600, 400, args.workers)),
        "sohas": to_sd(sohas_samples(args.sohas_dir, args.sohas_limit, args.seed)),
    }
    report = {"model": str(args.model), "sd_width": SD_WIDTH, "max_upscale": MAX_UPSCALE, "sets": {}}
    for set_name, samples in sets.items():
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            preds = list(pool.map(lambda s: scan(session, cv2.imread(s["path"])), samples))
        report["sets"][set_name] = {
            variant: [{"threshold": t, **score(samples, [p[variant] for p in preds], PHONE, t)} for t in SWEEP]
            for variant in ("full", "crops-sd", "crops-hd")
        }
        for variant, rows in report["sets"][set_name].items():
            line = "  ".join(f"{r['threshold']:.2f}:{r['recall']}/{r['negative_images_with_box']}" for r in rows[2:9])
            print(f"{set_name:6s} {variant:9s} recall/neg-rate  {line}", flush=True)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

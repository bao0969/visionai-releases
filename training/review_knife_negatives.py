#!/usr/bin/env python
"""Flag nominal hard negatives that a pretrained knife model finds suspicious."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw
from ultralytics import YOLO


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=Path("datasets/yolo-knife"))
    parser.add_argument("--model", type=Path, default=Path("training/models/yolov8n-oiv7.pt"))
    parser.add_argument("--confidence", type=float, default=0.03)
    parser.add_argument("--output", type=Path, default=Path("reports/knife-hard-negative-review.json"))
    parser.add_argument("--contact-sheet", type=Path, default=Path("reports/knife-hard-negative-review.jpg"))
    args = parser.parse_args()

    manifest = json.loads((args.dataset / "split_manifest.json").read_text(encoding="utf-8"))
    negatives = [row for row in manifest["assignments"] if row.get("status") == "ready" and row.get("kind") == "hard_negative"]
    sources = [str(args.dataset / row["image"]) for row in negatives]
    model = YOLO(str(args.model))
    knife_ids = [class_id for class_id, name in model.names.items() if name in {"Knife", "Kitchen knife"}]
    results = model.predict(sources, imgsz=640, conf=args.confidence, classes=knife_ids, device="cpu", batch=8, verbose=False)

    flagged = []
    tiles: list[Image.Image] = []
    for row, result in zip(negatives, results, strict=True):
        if result.boxes is None or len(result.boxes) == 0:
            continue
        detections = []
        for box in result.boxes:
            detections.append({
                "label": model.names[int(box.cls.item())],
                "confidence": round(float(box.conf.item()), 6),
                "xyxy": [round(float(value), 2) for value in box.xyxy[0].tolist()],
            })
        flagged.append({**row, "detections": detections})
        plotted = Image.fromarray(result.plot()[..., ::-1]).convert("RGB")
        plotted.thumbnail((320, 220))
        tile = Image.new("RGB", (340, 260), "white")
        tile.paste(plotted, ((340 - plotted.width) // 2, 20))
        ImageDraw.Draw(tile).text((8, 238), f"{row['target_split']} {Path(row['image']).name} max={max(d['confidence'] for d in detections):.3f}", fill="black")
        tiles.append(tile)

    payload = {"model": str(args.model), "confidence": args.confidence, "reviewed_negatives": len(negatives),
               "flagged": len(flagged), "items": flagged,
               "note": "Flagged items require visual review; they are not automatically deleted."}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if tiles:
        columns = 3
        rows = (len(tiles) + columns - 1) // columns
        sheet = Image.new("RGB", (columns * 340, rows * 260), "#dddddd")
        for index, tile in enumerate(tiles):
            sheet.paste(tile, ((index % columns) * 340, (index // columns) * 260))
        sheet.save(args.contact_sheet, quality=90)
    print(json.dumps({"reviewed_negatives": len(negatives), "flagged": len(flagged), "report": str(args.output)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

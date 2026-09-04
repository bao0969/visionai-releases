#!/usr/bin/env python
"""Run current production models on reviewed golden-set samples to populate predictions.

This reads reviewed golden-set JSONL and writes a new JSONL with predictions
added. It does NOT modify ground truth.

Usage:
    python training/capture_predictions.py \
        --manifest datasets/golden-cctv/manifest.jsonl \
        --out datasets/golden-cctv/manifest-with-predictions.jsonl \
        --knife-model public/models/knife/model.onnx \
        --confidence 0.45

For posture/phone: if production inference is not available offline,
predictions are left as empty arrays.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Optional

POSTURE_LABELS = {"standing", "sitting"}
PHONE_LABELS = {"using_phone", "not_using_phone"}
KNIFE_LABEL = "knife"


def _load_manifest(path: Path) -> list[dict]:
    records = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        record = json.loads(line)
        if record.get("review", {}).get("status") != "approved":
            continue
        records.append(record)
    return records


def _save_manifest(path: Path, records: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for record in records:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")


def _run_knife_model(records: list[dict], model_path: Path, confidence: float) -> list[dict]:
    try:
        from ultralytics import YOLO
        import cv2
    except ImportError as exc:
        print("Warning: ultralytics/cv2 not available; skipping knife predictions")
        return records

    if not model_path.exists():
        print(f"Warning: knife model not found at {model_path}; skipping knife predictions")
        return records

    model = YOLO(str(model_path))
    for record in records:
        if record["behavior"] != "knife":
            continue
        # Load frame
        media_path = Path(record["media_path"])
        if not media_path.exists():
            print(f"Warning: media not found for {record['sample_id']}")
            continue
        frame = None
        if media_path.suffix.lower() in {".jpg", ".jpeg", ".png", ".bmp", ".webp"}:
            frame = cv2.imread(str(media_path))
        else:
            cap = cv2.VideoCapture(str(media_path))
            ts_ms = record.get("timestamp_ms", 0)
            if ts_ms:
                cap.set(cv2.CAP_PROP_POS_MSEC, float(ts_ms))
            ok, frame = cap.read()
            cap.release()
        if frame is None:
            print(f"Warning: cannot decode frame for {record['sample_id']}")
            continue
        # Run inference
        result = model.predict(frame, imgsz=512, conf=confidence, device="cpu", verbose=False)[0]
        predictions = []
        if result.boxes is not None:
            for box in result.boxes:
                xyxy = box.xyxy[0].tolist()
                conf = float(box.conf.item())
                if conf >= confidence:
                    predictions.append({
                        "label": KNIFE_LABEL,
                        "bbox": [float(xyxy[0]), float(xyxy[1]), float(xyxy[2]), float(xyxy[3])],
                        "confidence": conf,
                    })
        record["prediction"] = predictions
    return records


def _run_posture_phone_models(records: list[dict]) -> list[dict]:
    # Production posture/phone inference requires the full Next.js runtime,
    # person tracker, pose extractor, etc. Not available as a standalone offline script.
    # Leave predictions empty; they can be captured from live logs or a future
    # dedicated offline runner if one is built.
    print("Info: production posture/phone offline inference not available; predictions left empty")
    return records


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path, help="Reviewed golden-set manifest")
    parser.add_argument("--out", required=True, type=Path, help="Output manifest with predictions")
    parser.add_argument("--knife-model", type=Path, default=Path("public/models/knife/model.onnx"))
    parser.add_argument("--confidence", type=float, default=0.45, help="Production confidence threshold")
    args = parser.parse_args()

    records = _load_manifest(args.manifest)
    if not records:
        print("No approved records to process")
        return 0

    # Knife predictions
    knife_records = [r for r in records if r["behavior"] == "knife"]
    if knife_records:
        print(f"Running knife model on {len(knife_records)} samples...")
        records = _run_knife_model(records, args.knife_model, args.confidence)

    # Posture/phone (not available offline)
    posture_phone_records = [r for r in records if r["behavior"] in {"posture", "phone_use"}]
    if posture_phone_records:
        records = _run_posture_phone_models(records)

    _save_manifest(args.out, records)
    print(f"Written {len(records)} records with predictions to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
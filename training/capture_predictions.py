#!/usr/bin/env python
"""Run current production models on reviewed golden-set samples to populate predictions.

This reads reviewed golden-set JSONL and writes a new JSONL with predictions
added. It does NOT modify ground truth.

Usage:
    python training/capture_predictions.py \
        --manifest datasets/golden-cctv/manifest.jsonl \
        --out datasets/golden-cctv/manifest-with-predictions.jsonl \
        --knife-model public/models/knife/model.onnx

Knife confidence defaults to the shipped model manifest, as in the dashboard.
Use --confidence explicitly to reproduce another model's operating point.
This is a single-frame detector capture, not a replay of the dashboard's person
crops, scan confirmation, association or alert timers.

Every record gets an explicit `prediction_status`, because an empty
`prediction` list is only a true negative when inference ran and found nothing.
Leaving it empty without saying why (what this used to do for posture/phone, and
for every decode failure) had the evaluator score each one as a correct
rejection, so a broken capture run raised precision.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

POSTURE_LABELS = {"standing", "sitting"}
PHONE_LABELS = {"using_phone", "not_using_phone"}
KNIFE_LABEL = "knife"
MODEL_MANIFEST = Path(__file__).resolve().parents[1] / "public" / "models" / "manifest.json"


def capture_confidence(override: float | None, manifest_path: Path = MODEL_MANIFEST) -> float:
    """Resolve the detector's score floor without silently reverting to knife-v1.

    Filtering at 0.45 discards knife-v2 detections production accepts at 0.20;
    those boxes cannot be recovered by the golden evaluator's later sweep.
    An unreadable manifest must therefore stop capture unless a threshold was
    explicitly supplied.
    """
    value = override
    if value is None:
        try:
            value = json.loads(manifest_path.read_text(encoding="utf-8"))["knife"]["threshold"]
        except (OSError, KeyError, TypeError, ValueError) as exc:
            raise ValueError(
                f"Cannot read knife threshold from {manifest_path}; provide --confidence explicitly."
            ) from exc
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 < value < 1:
        raise ValueError("Knife confidence must be a finite number strictly between 0 and 1.")
    return float(value)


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
    except ImportError:
        print("Warning: ultralytics/cv2 not available; skipping knife predictions")
        return _mark(records, "knife", "not_run", "ultralytics/cv2 not installed")

    if not model_path.exists():
        print(f"Warning: knife model not found at {model_path}; skipping knife predictions")
        return _mark(records, "knife", "not_run", f"knife model not found at {model_path}")

    model = YOLO(str(model_path))
    for record in records:
        if record["behavior"] != "knife":
            continue
        # Load frame
        media_path = Path(record["media_path"])
        if not media_path.exists():
            print(f"Warning: media not found for {record['sample_id']}")
            record["prediction"] = []
            record["prediction_status"] = "not_run"
            record["prediction_status_reason"] = "media file not found"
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
            record["prediction"] = []
            record["prediction_status"] = "failed"
            record["prediction_status_reason"] = "frame could not be decoded"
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
        record["prediction_status"] = "ran"
    return records


def _mark(records: list[dict], behavior: str, status: str, reason: str) -> list[dict]:
    """Record why a behaviour produced no prediction, instead of leaving an empty
    list that reads downstream as a confident negative."""
    for record in records:
        if record["behavior"] != behavior:
            continue
        record.setdefault("prediction", [])
        record["prediction_status"] = status
        record["prediction_status_reason"] = reason
    return records


def _run_posture_phone_models(records: list[dict]) -> list[dict]:
    """Posture and phone predictions do not come from here.

    The detector part is reproduced by training/offline_coco_adapter.py; tracking,
    association and temporal confirmation are the production TypeScript modules,
    driven by lib/replay/replay.ts. Either route is a deliberate choice, so this
    script marks the records "skipped" with that reason rather than writing an
    empty prediction list that the evaluator would score as a correct negative.
    """
    print("Info: posture/phone predictions are produced by offline_coco_adapter.py + lib/replay; marking skipped")
    reason = (
        "posture/phone predictions are produced by training/offline_coco_adapter.py (detector) "
        "and lib/replay/replay.ts (tracking, association, temporal confirmation)"
    )
    _mark(records, "posture", "skipped", reason)
    _mark(records, "phone_use", "skipped", reason)
    return records


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path, help="Reviewed golden-set manifest")
    parser.add_argument("--out", required=True, type=Path, help="Output manifest with predictions")
    parser.add_argument("--knife-model", type=Path, default=Path("public/models/knife/model.onnx"))
    parser.add_argument("--model-manifest", type=Path, default=MODEL_MANIFEST,
                        help="Model manifest supplying the default knife threshold")
    parser.add_argument("--confidence", type=float,
                        help="Explicit knife threshold override; defaults to the model manifest")
    args = parser.parse_args(argv)

    records = _load_manifest(args.manifest)
    if not records:
        print("No approved records to process")
        return 0

    # Knife predictions
    knife_records = [r for r in records if r["behavior"] == "knife"]
    if knife_records:
        try:
            confidence = capture_confidence(args.confidence, args.model_manifest)
        except ValueError as exc:
            parser.error(str(exc))
        print(f"Running knife model on {len(knife_records)} samples at confidence {confidence:g}...")
        records = _run_knife_model(records, args.knife_model, confidence)

    # Posture/phone (not available offline)
    posture_phone_records = [r for r in records if r["behavior"] in {"posture", "phone_use"}]
    if posture_phone_records:
        records = _run_posture_phone_models(records)

    _save_manifest(args.out, records)
    print(f"Written {len(records)} records with predictions to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

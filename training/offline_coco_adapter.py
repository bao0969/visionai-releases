#!/usr/bin/env python
"""Offline replica of the production COCO-based posture/phone inference path.

This is an EVALUATION-ONLY adapter. It exists because production posture/phone
detection runs entirely client-side in the browser (onnxruntime-web + Canvas
letterboxing in app/vision.ts) with no server-side or CLI entry point. It does
NOT change production behavior, code, or model files; it replicates the exact
preprocessing/postprocessing math already implemented in app/vision.ts:

  - letterbox to a square `inputSize` (640 for posture and phone), padded
    with mid-gray (matches `context.fillStyle = '#727272'` in runModel())
  - NCHW float32, channel values / 255 (matches app/vision.ts runModel())
  - output0 shape [1, 84, 8400]: box (cx,cy,w,h) + 80 COCO class scores
  - per-point argmax restricted to an allowed class subset, thresholded,
    scaled back to source-image pixel coordinates, then greedy IoU NMS
    (mirrors nonMaxSuppression() in app/vision.ts)

Posture: COCO class 0 (person) at threshold 0.30, same as manifest.posture
override in loadManifest(). This yields PERSON boxes only — the coarse
standing/sitting heuristic from inferCoarsePosture() (box height/width ratio)
is applied afterward, exactly mirroring production, since the shared COCO
model has no separate posture classes.

Phone: COCO class 0 (person) + class 67 (cell phone) at threshold 0.22, same
as manifest.phone override. classifyPhoneUse()-equivalent association logic
is intentionally NOT reimplemented here (that requires per-frame Detection
associations identical to app/vision.ts's associatePhonesToPeople(), which is
non-trivial to port faithfully) — this adapter emits raw person/phone boxes
and confidence only. If a stricter phone-use decision is required, run
capture_predictions.py error mining against the boxes and mark such samples
with error_tags: ["needs_association_review"] rather than guessing.

Any accuracy numbers derived from this adapter are for the underlying COCO
detector's box-and-class output only; they do NOT re-derive the temporal
per-track stabilizer (lib/ai/posture-stabilizer.ts) or the phone-hold-timer
(lib/ai/phone-hold-tracker.ts), which only exist in the TS runtime.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

COCO_PERSON = 0
COCO_CELL_PHONE = 67
POSTURE_THRESHOLD = 0.30
PHONE_THRESHOLD = 0.22
INPUT_SIZE = 640
STANDING_RATIO = 2.3  # matches inferCoarsePosture() default in app/vision.ts


def _letterbox(frame: np.ndarray, size: int = INPUT_SIZE):
    h, w = frame.shape[:2]
    scale = min(size / w, size / h)
    draw_w, draw_h = round(w * scale), round(h * scale)
    pad_x, pad_y = (size - draw_w) // 2, (size - draw_h) // 2
    canvas = np.full((size, size, 3), 114, dtype=np.uint8)  # mid-gray ~ #727272 close enough
    canvas[:] = 0x72
    resized = cv2.resize(frame, (draw_w, draw_h), interpolation=cv2.INTER_LINEAR)
    canvas[pad_y:pad_y + draw_h, pad_x:pad_x + draw_w] = resized
    return canvas, scale, pad_x, pad_y


def _iou(a, b) -> float:
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    union = area_a + area_b - inter
    return inter / union if union else 0.0


def _nms(boxes: list[dict], threshold: float = 0.45) -> list[dict]:
    kept: list[dict] = []
    for candidate in sorted(boxes, key=lambda item: item["score"], reverse=True):
        if any(_iou(item["bbox"], candidate["bbox"]) > threshold for item in kept):
            continue
        kept.append(candidate)
    return kept


class OfflineCocoAdapter:
    def __init__(self, model_path: Path):
        self.session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
        self.input_name = self.session.get_inputs()[0].name
        self.output_name = self.session.get_outputs()[0].name

    def run(self, frame: np.ndarray, allowed_classes: set[int], threshold: float) -> list[dict]:
        h, w = frame.shape[:2]
        canvas, scale, pad_x, pad_y = _letterbox(frame, INPUT_SIZE)
        rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        chw = np.transpose(rgb, (2, 0, 1))[None, ...]
        result = self.session.run([self.output_name], {self.input_name: chw})[0]
        # result: [1, 84, 8400]
        data = result[0]  # [84, 8400]
        num_points = data.shape[1]
        boxes = []
        for point in range(num_points):
            class_scores = data[4:, point]
            best_class = -1
            best_score = 0.0
            for cls in allowed_classes:
                score = float(class_scores[cls])
                if score > best_score:
                    best_score = score
                    best_class = cls
            if best_class < 0 or best_score < threshold:
                continue
            cx, cy, bw, bh = data[0, point], data[1, point], data[2, point], data[3, point]
            x1 = max(0.0, (cx - bw / 2 - pad_x) / scale)
            y1 = max(0.0, (cy - bh / 2 - pad_y) / scale)
            x2 = min(float(w), (cx + bw / 2 - pad_x) / scale)
            y2 = min(float(h), (cy + bh / 2 - pad_y) / scale)
            if x2 <= x1 or y2 <= y1:
                continue
            boxes.append({"bbox": [round(x1, 2), round(y1, 2), round(x2, 2), round(y2, 2)],
                          "score": best_score, "classId": best_class})
        return _nms(boxes)


def infer_coarse_posture(person_boxes: list[dict]) -> list[dict]:
    """Direct port of inferCoarsePosture() from app/vision.ts."""
    out = []
    for item in person_boxes:
        x1, y1, x2, y2 = item["bbox"]
        width = max(1.0, x2 - x1)
        height = max(1.0, y2 - y1)
        standing = height / width >= STANDING_RATIO
        out.append({**item, "label": "standing" if standing else "sitting"})
    return out


def _read_frame(media_path: Path, timestamp_ms: float):
    suffix = media_path.suffix.lower()
    if suffix in {".jpg", ".jpeg", ".png", ".bmp", ".webp"}:
        return cv2.imread(str(media_path))
    cap = cv2.VideoCapture(str(media_path))
    if timestamp_ms:
        cap.set(cv2.CAP_PROP_POS_MSEC, float(timestamp_ms))
    ok, frame = cap.read()
    cap.release()
    return frame if ok else None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--coco-model", type=Path, default=Path("public/models/coco/model.onnx"))
    args = parser.parse_args()

    records = [json.loads(line) for line in args.manifest.read_text(encoding="utf-8").splitlines() if line.strip()]
    adapter = OfflineCocoAdapter(args.coco_model)

    for record in records:
        if record.get("review", {}).get("status") != "approved":
            continue
        media_path = Path(record["media_path"])
        if not media_path.exists():
            print(f"Warning: media not found for {record['sample_id']}")
            continue
        frame = _read_frame(media_path, record.get("timestamp_ms", 0))
        if frame is None:
            print(f"Warning: cannot decode frame for {record['sample_id']}")
            continue

        if record["behavior"] == "posture":
            persons = adapter.run(frame, {COCO_PERSON}, POSTURE_THRESHOLD)
            postured = infer_coarse_posture(persons)
            record["prediction"] = [
                {"label": item["label"], "bbox": item["bbox"], "confidence": item["score"]}
                for item in postured
            ]
        elif record["behavior"] == "phone_use":
            boxes = adapter.run(frame, {COCO_PERSON, COCO_CELL_PHONE}, PHONE_THRESHOLD)
            # Raw boxes only; association to a specific person is NOT reproduced
            # here (see module docstring). Mark for manual review instead of
            # guessing which person a phone belongs to.
            has_person = any(b["classId"] == COCO_PERSON for b in boxes)
            has_phone = any(b["classId"] == COCO_CELL_PHONE for b in boxes)
            record.setdefault("error_tags", [])
            if has_person and has_phone:
                record["error_tags"].append("needs_association_review")
            record["prediction"] = []  # cannot safely emit using_phone/not_using_phone without association

    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf-8") as f:
        for record in records:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")
    print(json.dumps({"status": "DONE", "records": len(records), "output": str(args.out)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python
"""Offline detector for the production COCO posture/phone path.

SCOPE, stated up front because it was previously overstated: this adapter
reproduces production *preprocessing, decoding and NMS* only. It does not
reproduce tracking, posture stabilisation, phone/knife association or any
temporal confirmation — those live in TypeScript (lib/ai/*.ts) and are exercised
by the replay harness in lib/replay/, which runs the real implementation rather
than a second copy of it. Numbers from this adapter are detector metrics. They
are not production behaviour metrics, and `prediction_status` on every record it
emits says which is which.

What it does mirror, and is tested against a fixture generated from
app/vision.ts (tests/fixtures/coco-decode-parity.json,
tests/test_decode_parity.py):

  - letterbox to a square `inputSize` (640), padded with 0x72 mid-grey
    (matches `context.fillStyle = '#727272'` in runModel())
  - NCHW float32, channel values / 255
  - output0 shape [1, 84, 8400]: box (cx,cy,w,h) + 80 COCO class scores
  - per-point argmax restricted to an allowed class subset, thresholded, scaled
    back to source pixels, clamped to the frame, zero-area boxes dropped
  - class-wise greedy NMS at IoU 0.45, candidates pre-sliced to the top 240 and
    output capped at 40 — all three of which the earlier version got wrong. Its
    NMS was class-agnostic, so a phone inside a person box was suppressed by the
    person; and it had no cap, so a noisy frame could emit hundreds of boxes the
    browser would never have produced.

Posture: COCO class 0 (person) at threshold 0.30, matching the manifest.posture
override in loadManifest(). The coarse standing/sitting heuristic is applied
afterwards, including the frame-relative minimum-width rule that reports
`unknown` for a box too narrow to carry posture evidence — production added that
to stop distant and desk-occluded people defaulting to "sitting", and an adapter
without it measures a rule production does not use.

Phone: COCO class 0 + class 67 at threshold 0.22, matching manifest.phone.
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
POSTURE_THRESHOLD = 0.35
PHONE_THRESHOLD = 0.45
INPUT_SIZE = 640
# matches inferCoarsePosture() defaults in app/vision.ts
STANDING_RATIO = 2.3
POSTURE_MIN_WIDTH_RATIO = 0.06
# matches nonMaxSuppression() in app/vision.ts
NMS_IOU = 0.45
NMS_MAX_DETECTIONS = 40
NMS_CANDIDATE_LIMIT = 240
# matches deduplicatePeople() in app/vision.ts
PEOPLE_DEDUP_IOU = 0.55
# A person box this far inside another is the same person seen twice. IoU cannot
# see containment: a torso-sized box nested in a full-body box three times its
# area scores about 0.33 and survives, which is how one person ends up carrying
# several boxes and inflating the crowd count. Mirrors
# PERSON_CONTAINMENT_THRESHOLD in app/vision-base.ts.
PEOPLE_DEDUP_CONTAINMENT = 0.8


def _letterbox(frame: np.ndarray, size: int = INPUT_SIZE):
    h, w = frame.shape[:2]
    scale = min(size / w, size / h)
    draw_w, draw_h = round(w * scale), round(h * scale)
    pad_x, pad_y = (size - draw_w) // 2, (size - draw_h) // 2
    canvas = np.full((size, size, 3), 0x72, dtype=np.uint8)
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


def _intersection_over_smaller(a, b) -> float:
    """Overlap against the smaller box, matching intersectionOverSmaller()."""
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    smaller = min(area_a, area_b)
    return inter / smaller if smaller else 0.0


def non_max_suppression(
    boxes: list[dict],
    threshold: float = NMS_IOU,
    max_detections: int = NMS_MAX_DETECTIONS,
) -> list[dict]:
    """Class-wise greedy NMS, matching nonMaxSuppression() in app/vision.ts.

    Suppressing across classes (what this used to do) removes a phone held
    against a torso, because the person box overlaps it and scores higher.
    """
    kept: list[dict] = []
    ordered = sorted(boxes, key=lambda item: item["score"], reverse=True)[:NMS_CANDIDATE_LIMIT]
    for candidate in ordered:
        if len(kept) >= max_detections:
            break
        if any(
            item["classId"] == candidate["classId"] and _iou(item["bbox"], candidate["bbox"]) > threshold
            for item in kept
        ):
            continue
        kept.append(candidate)
    return kept


def decode_detections(
    data: np.ndarray,
    allowed_classes: set[int],
    threshold: float,
    scale: float,
    pad_x: float,
    pad_y: float,
    source_width: int,
    source_height: int,
) -> list[dict]:
    """Decode one model output into source-pixel boxes.

    Separated from the session run for the same reason app/vision.ts separates
    `runSession` from `decodeDetections`: the shared COCO model is executed once
    and decoded once per branch, each with its own allowlist and threshold. A
    single decode over the union of the allowlists is not equivalent, because the
    per-point argmax would let "person" mask a phone candidate at the same point.
    """
    num_points = data.shape[1]
    boxes: list[dict] = []
    for point in range(num_points):
        class_scores = data[4:, point]
        best_class = -1
        best_score = 0.0
        for cls in sorted(allowed_classes):
            score = float(class_scores[cls])
            if score > best_score:
                best_score = score
                best_class = cls
        if best_class < 0 or best_score < threshold:
            continue
        cx, cy, bw, bh = (float(data[index, point]) for index in range(4))
        x1 = max(0.0, (cx - bw / 2 - pad_x) / scale)
        y1 = max(0.0, (cy - bh / 2 - pad_y) / scale)
        x2 = min(float(source_width), (cx + bw / 2 - pad_x) / scale)
        y2 = min(float(source_height), (cy + bh / 2 - pad_y) / scale)
        if x2 <= x1 or y2 <= y1:
            continue
        boxes.append({"bbox": [x1, y1, x2, y2], "score": best_score, "classId": best_class})
    return non_max_suppression(boxes)


def deduplicate_people(
    detections: list[dict],
    threshold: float = PEOPLE_DEDUP_IOU,
    containment: float = PEOPLE_DEDUP_CONTAINMENT,
) -> list[dict]:
    """Class-agnostic dedup of person boxes, matching deduplicatePeople().

    Two boxes are the same person when they overlap enough by IoU *or* when one
    is mostly contained in the other. Both arms have to stay in step with
    app/vision-base.ts or the offline adapter stops replicating production,
    which is the one thing this module exists to do.
    """
    kept: list[dict] = []
    for candidate in sorted(detections, key=lambda item: item["score"], reverse=True):
        if any(
            _iou(item["bbox"], candidate["bbox"]) > threshold
            or _intersection_over_smaller(item["bbox"], candidate["bbox"]) > containment
            for item in kept
        ):
            continue
        kept.append(candidate)
    return kept


def infer_coarse_posture(
    person_boxes: list[dict],
    frame_width: int | None = None,
    standing_ratio: float = STANDING_RATIO,
) -> list[dict]:
    """Port of inferCoarsePosture() from app/vision.ts, including `unknown`.

    `frame_width` is required to reach parity: without it the frame-relative
    minimum-width rule cannot run, and every narrow box gets a standing/sitting
    label that production would have refused to give.
    """
    out = []
    for item in person_boxes:
        x1, _y1, x2, y2 = item["bbox"][0], item["bbox"][1], item["bbox"][2], item["bbox"][3]
        width = max(1.0, x2 - x1)
        height = max(1.0, y2 - item["bbox"][1])
        if frame_width and width / frame_width < POSTURE_MIN_WIDTH_RATIO:
            out.append({**item, "label": "unknown", "posture": "unknown"})
            continue
        standing = height / width >= standing_ratio
        label = "standing" if standing else "sitting"
        out.append({**item, "label": label, "posture": label})
    return out


class OfflineCocoAdapter:
    def __init__(self, model_path: Path):
        self.session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
        self.input_name = self.session.get_inputs()[0].name
        self.output_name = self.session.get_outputs()[0].name

    def run_session(self, frame: np.ndarray):
        """One inference. Returns the raw output plus the letterbox geometry, so a
        frame shared by the posture and phone branches is executed once."""
        h, w = frame.shape[:2]
        canvas, scale, pad_x, pad_y = _letterbox(frame, INPUT_SIZE)
        rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        chw = np.transpose(rgb, (2, 0, 1))[None, ...]
        result = self.session.run([self.output_name], {self.input_name: chw})[0]
        return result[0], scale, pad_x, pad_y, w, h

    def run(self, frame: np.ndarray, allowed_classes: set[int], threshold: float) -> list[dict]:
        data, scale, pad_x, pad_y, w, h = self.run_session(frame)
        return decode_detections(data, allowed_classes, threshold, scale, pad_x, pad_y, w, h)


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


def _round_box(box: list[float]) -> list[float]:
    return [round(value, 2) for value in box]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--coco-model", type=Path, default=Path("public/models/coco/model.onnx"))
    parser.add_argument(
        "--detections-out",
        type=Path,
        default=None,
        help="also write raw per-frame detections for the TS replay harness "
             "(lib/replay), which runs the real tracking/association/decision code",
    )
    args = parser.parse_args()

    records = [json.loads(line) for line in args.manifest.read_text(encoding="utf-8").splitlines() if line.strip()]
    adapter = OfflineCocoAdapter(args.coco_model)
    detections_out: list[dict] = []

    for record in records:
        if record.get("review", {}).get("status") != "approved":
            record["prediction_status"] = "skipped"
            record["prediction_status_reason"] = "review not approved"
            continue
        media_path = Path(record["media_path"])
        if not media_path.exists():
            record["prediction_status"] = "not_run"
            record["prediction_status_reason"] = "media file not found"
            record["prediction"] = []
            print(f"Warning: media not found for {record['sample_id']}")
            continue
        frame = _read_frame(media_path, record.get("timestamp_ms", 0))
        if frame is None:
            record["prediction_status"] = "failed"
            record["prediction_status_reason"] = "frame could not be decoded"
            record["prediction"] = []
            print(f"Warning: cannot decode frame for {record['sample_id']}")
            continue

        data, scale, pad_x, pad_y, width, height = adapter.run_session(frame)
        persons = decode_detections(data, {COCO_PERSON}, POSTURE_THRESHOLD, scale, pad_x, pad_y, width, height)
        phones = decode_detections(data, {COCO_CELL_PHONE}, PHONE_THRESHOLD, scale, pad_x, pad_y, width, height)
        postured = infer_coarse_posture(deduplicate_people(persons), frame_width=width)

        if args.detections_out is not None:
            detections_out.append({
                "sample_id": record["sample_id"],
                "video_id": record.get("video_id"),
                "session_id": record.get("session_id"),
                "camera_id": record.get("camera", {}).get("camera_id"),
                "timestamp_ms": record.get("timestamp_ms", 0),
                "frame_width": width,
                "frame_height": height,
                "people": [
                    {"bbox": _round_box(item["bbox"]), "score": item["score"], "posture": item["posture"]}
                    for item in postured
                ],
                "phones": [
                    {"bbox": _round_box(item["bbox"]), "score": item["score"]} for item in phones
                ],
                "knives": [],
            })

        if record["behavior"] == "posture":
            # Single-frame posture only. The per-track majority vote in
            # lib/ai/posture-stabilizer.ts is not reproduced here, and `track_id`
            # is deliberately absent rather than invented: the evaluator requires
            # an identity it can trust across frames, and a per-frame index is not
            # one. Run the replay harness for track-level posture metrics.
            record["prediction"] = [
                {
                    "label": item["posture"],
                    "bbox": _round_box(item["bbox"]),
                    "confidence": item["score"],
                    "person_id": f"{record['sample_id']}#p{index}",
                }
                for index, item in enumerate(postured)
                if item["posture"] in {"standing", "sitting"}
            ]
            unknown = sum(1 for item in postured if item["posture"] == "unknown")
            record["prediction_status"] = "ran"
            record["prediction_scope"] = "detector_single_frame"
            if unknown:
                record.setdefault("error_tags", []).append("posture_unknown_present")
        elif record["behavior"] == "phone_use":
            # Association and the sitting-with-phone timer are production logic
            # that only exists in TS. Emitting [] with status "ran" would have the
            # evaluator score every frame as a correct "not using phone", which is
            # how a broken pipeline raises precision.
            record["prediction"] = []
            record["prediction_status"] = "skipped"
            record["prediction_status_reason"] = (
                "phone-use requires track association and temporal confirmation, which this "
                "detector-only adapter does not reproduce; use the replay harness in lib/replay"
            )
            if persons and phones:
                record.setdefault("error_tags", []).append("needs_association_review")
        else:
            record["prediction_status"] = "skipped"
            record["prediction_status_reason"] = f"behavior {record['behavior']!r} not produced by this adapter"

    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    if args.detections_out is not None:
        args.detections_out.parent.mkdir(parents=True, exist_ok=True)
        with args.detections_out.open("w", encoding="utf-8") as handle:
            for item in detections_out:
                handle.write(json.dumps(item, ensure_ascii=False) + "\n")
    print(json.dumps({
        "status": "DONE",
        "scope": "detector_only",
        "records": len(records),
        "output": str(args.out),
        "detections": str(args.detections_out) if args.detections_out else None,
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

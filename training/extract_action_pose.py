"""Offline video -> shipped YOLO person detector -> ByteTrack -> MediaPipe poses.

Produces dense, tracked clips for MMAction2, without changing the browser tracker
or the alert path. All media remains local. Optional research dependencies are
imported only when this command is run in its isolated environment.
"""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np

from training.action_pose_bridge import build_action_clip, finite_number
from training.mmaction_candidate import digest_file
from training.offline_coco_adapter import _letterbox, decode_detections, deduplicate_people

ROOT = Path(__file__).resolve().parents[1]
POSE_MODEL_SHA256 = "4eaa5eb7a98365221087693fcc286334cf0858e2eb6e15b506aa4a7ecdcec4ad"


def source_timestamp_ms(value: object, previous: float | None) -> float:
    timestamp = finite_number(value, "decoded presentation timestamp")
    if timestamp < 0 or (previous is not None and timestamp <= previous):
        raise ValueError("decoder presentation timestamps unavailable or discontinuous; no nominal-FPS timestamp fabrication")
    return timestamp


def crop_bounds(box: list[float], width: int, height: int) -> tuple[int, int, int, int]:
    x1, y1, x2, y2 = box
    padx, pady = (x2 - x1) * 0.1, (y2 - y1) * 0.1
    x, y = max(0, math.floor(x1 - padx)), max(0, math.floor(y1 - pady))
    right, bottom = min(width, math.ceil(x2 + padx)), min(height, math.ceil(y2 + pady))
    if right - x < 2 or bottom - y < 2:
        raise ValueError("person crop too small")
    return x, y, right - x, bottom - y


def project_crop_landmarks(landmarks: list[dict], crop: tuple[int, int, int, int], padding: tuple[int, int], side: int) -> list[dict]:
    x, y, width, height = crop
    px, py = padding
    result = []
    for joint in landmarks:
        source_x, source_y = x + joint["x"] * side - px, y + joint["y"] * side - py
        visible = x <= source_x <= x + width and y <= source_y <= y + height
        result.append({"x": source_x, "y": source_y,
                       "visibility": joint["visibility"] if visible else 0.0})
    return result


def pose_belongs_to_target(landmarks: list[dict], target_id: int, boxes: dict[int, list[float]]) -> bool:
    anchors = [landmarks[i] for i in (11, 12, 23, 24) if landmarks[i]["visibility"] >= 0.3]
    if len(anchors) < 2:
        return False
    x = sum(joint["x"] for joint in anchors) / len(anchors)
    y = sum(joint["y"] for joint in anchors) / len(anchors)
    x1, y1, x2, y2 = boxes[target_id]
    if not x1 <= x <= x2 or not y1 <= y <= y2:
        return False
    # A square person crop can contain a neighbour. Reject its skeleton instead
    # of attaching it to the requested person's ID. This is still a heuristic,
    # not a verified guarantee against identity switches during occlusion.
    def distance(box):
        a, b, c, d = box
        return ((x - (a + c) / 2) / max(c - a, 1)) ** 2 + ((y - (b + d) / 2) / max(d - b, 1)) ** 2
    own = distance(boxes[target_id])
    return all(own < distance(box) for track_id, box in boxes.items() if track_id != target_id)


class CpuPersonDetector:
    def __init__(self, model_path: Path):
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(model_path), sess_options=options, providers=["CPUExecutionProvider"])
        self.input_name = self.session.get_inputs()[0].name

    def predict(self, bgr) -> list[dict]:
        import cv2

        height, width = bgr.shape[:2]
        canvas, scale, px, py = _letterbox(bgr, 640)
        rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        output = self.session.run(None, {self.input_name: np.transpose(rgb, (2, 0, 1))[None]})[0][0]
        if output.shape != (84, 8400):
            raise ValueError("unsupported person model output; this adapter is pinned to the shipped raw COCO detector")
        return deduplicate_people(decode_detections(output, {0}, 0.3, scale, px, py, width, height))


def extract_clip(video_path: Path, pose_model: Path, coco_model: Path, max_frames: int = 160) -> dict:
    import cv2
    import mediapipe as mp
    import supervision as sv
    from trackers import ByteTrackTracker

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise ValueError("video could not be opened")
    landmarker = None
    started = time.perf_counter()
    try:
        fps = cap.get(cv2.CAP_PROP_FPS)
        if not math.isfinite(fps) or not 8 <= fps <= 120:
            raise ValueError("video FPS must be known and in 8..120; no assumed timestamps")
        detector = CpuPersonDetector(coco_model)
        tracker = ByteTrackTracker(frame_rate=fps, track_activation_threshold=0.3,
                                   high_conf_det_threshold=0.3, minimum_consecutive_frames=2)
        options = mp.tasks.vision.PoseLandmarkerOptions(
            base_options=mp.tasks.BaseOptions(model_asset_path=str(pose_model)),
            running_mode=mp.tasks.vision.RunningMode.IMAGE, num_poses=1,
            min_pose_detection_confidence=0.5, min_pose_presence_confidence=0.5)
        landmarker = mp.tasks.vision.PoseLandmarker.create_from_options(options)
        frames = []
        width = height = None
        rejected_poses = 0
        expected_ids = set()
        previous_timestamp = None
        for index in range(max_frames):
            ok, bgr = cap.read()
            if not ok:
                break
            timestamp_ms = source_timestamp_ms(cap.get(cv2.CAP_PROP_POS_MSEC), previous_timestamp)
            previous_timestamp = timestamp_ms
            h, w = bgr.shape[:2]
            if width is None:
                width, height = w, h
            elif (width, height) != (w, h):
                raise ValueError("frame dimensions changed; split the video at the discontinuity")
            detections = detector.predict(bgr)
            observed = sv.Detections(
                xyxy=np.array([row["bbox"] for row in detections], dtype=np.float32).reshape(-1, 4),
                confidence=np.array([row["score"] for row in detections], dtype=np.float32),
                class_id=np.zeros(len(detections), dtype=np.int32))
            tracked = tracker.update(observed, timestamp=timestamp_ms / 1000)
            boxes = {int(track_id): [float(v) for v in box]
                     for track_id, box in zip(tracked.tracker_id, tracked.xyxy, strict=True) if track_id >= 0}
            if len(boxes) > 2:
                raise ValueError("more than two visible people; select an explicit interaction region before STGCN++")
            expected_ids.update(str(track_id) for track_id in boxes)
            people = []
            for track_id, box in boxes.items():
                x, y, cw, ch = crop_bounds(box, w, h)
                # Keep only this person's rectangle, then pad to a square. An
                # expanded square taken directly from the source also includes
                # the neighbour, causing both IDs to receive one person's pose.
                side = max(cw, ch)
                px, py = (side - cw) // 2, (side - ch) // 2
                tile = np.full((side, side, 3), 114, dtype=np.uint8)
                tile[py:py + ch, px:px + cw] = bgr[y:y + ch, x:x + cw]
                rgb = cv2.cvtColor(tile, cv2.COLOR_BGR2RGB)
                result = landmarker.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb)))
                if not result.pose_landmarks:
                    continue
                raw = [{"x": joint.x, "y": joint.y, "visibility": float(joint.visibility or 0)}
                       for joint in result.pose_landmarks[0]]
                landmarks = project_crop_landmarks(raw, (x, y, cw, ch), (px, py), side)
                if not pose_belongs_to_target(landmarks, track_id, boxes):
                    rejected_poses += 1
                    continue
                people.append({"track_id": str(track_id), "landmarks": landmarks})
            frames.append({"timestamp_ms": timestamp_ms, "people": people})
        payload = {"schema": "visionai.action_pose.v1", "sample_id": video_path.stem,
                   "layout": "mediapipe33", "coordinates": "pixel", "width": width, "height": height,
                   "expected_track_ids": sorted(expected_ids),
                   "frames": frames}
        clip = build_action_clip(payload)
        output = clip.to_json()
        output["provenance"] = {"source_video": str(video_path.resolve()), "source_fps": fps,
                                "tracker": "roboflow/trackers ByteTrackTracker 2.6.1",
                                "pose": "MediaPipe Full; padded per-person rectangle", "pose_model_sha256": digest_file(pose_model),
                                "person_model_sha256": digest_file(coco_model), "ambiguous_poses_rejected": rejected_poses,
                                "timestamp_source": "decoder CAP_PROP_POS_MSEC; never index/nominal FPS",
                                "processing_seconds": time.perf_counter() - started,
                                "scope": "offline candidate input; no production behavior/alert parity claim"}
        return output
    finally:
        cap.release()
        if landmarker is not None:
            landmarker.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--video", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--pose-model", type=Path, default=ROOT / "public/models/pose/pose_landmarker_full.task")
    parser.add_argument("--coco-model", type=Path, default=ROOT / "public/models/coco/model.onnx")
    parser.add_argument("--max-frames", type=int, default=160)
    args = parser.parse_args(argv)
    if args.out.exists():
        parser.error("output already exists; use a new file")
    if not 16 <= args.max_frames <= 600:
        parser.error("max-frames must be in 16..600")
    try:
        if digest_file(args.pose_model) != POSE_MODEL_SHA256:
            raise ValueError("pose model does not match the shipped MediaPipe Full asset")
        manifest = json.loads((ROOT / "public/models/manifest.json").read_text(encoding="utf-8"))
        # The manifest publishes this shared COCO binary through its posture
        # and phone aliases; it deliberately has no separate `coco` entry.
        if digest_file(args.coco_model) != manifest["posture"]["sha256"]:
            raise ValueError("person model does not match the shipped COCO manifest")
        output = extract_clip(args.video, args.pose_model, args.coco_model, args.max_frames)
    except (ValueError, OSError, ImportError, RuntimeError) as exc:
        parser.error(str(exc))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(output, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    print(json.dumps({"status": "DENSE_TRACKED_POSE_EXTRACTED", "quality": output["quality"],
                      "provenance": output["provenance"], "alerts_enabled": False}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

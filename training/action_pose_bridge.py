"""Convert reviewed pose clips to MMAction2/PySKL's COCO17 2D contract.

MediaPipe visibility is used as a score proxy, not a calibrated COCO confidence.
Untracked multi-person extractor output is rejected rather than mixing identities.
This module performs no training, networking, or production alert decisions.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

COCO17_FROM_MEDIAPIPE33 = (0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28)
MAX_FRAMES = 600
MIN_FRAMES = 16
MIN_SAMPLE_HZ = 8.0
MAX_FRAME_GAP_MS = 500.0
MIN_VISIBLE_JOINTS = 8
MIN_POSE_FRAME_SHARE = 0.6


def finite_number(value: object, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite number")
    return float(value)


def positive_dimension(value: object, name: str) -> int:
    result = finite_number(value, name)
    if not result.is_integer() or not 1 <= result <= 16384:
        raise ValueError(f"{name} must be an integer in 1..16384")
    return int(result)


def mediapipe_to_coco17(landmarks: list, width: int, height: int, coordinates: str) -> tuple[np.ndarray, np.ndarray]:
    if not isinstance(landmarks, list) or len(landmarks) != 33:
        raise ValueError("MediaPipe input must have exactly 33 landmarks")
    if coordinates not in ("normalized", "pixel"):
        raise ValueError("coordinates must explicitly be normalized or pixel")
    points = np.zeros((17, 2), dtype=np.float32)
    scores = np.zeros(17, dtype=np.float32)
    for target, source in enumerate(COCO17_FROM_MEDIAPIPE33):
        joint = landmarks[source]
        if not isinstance(joint, dict):
            raise ValueError("MediaPipe landmarks must be objects")
        x = finite_number(joint.get("x"), "landmark x")
        y = finite_number(joint.get("y"), "landmark y")
        visibility = joint.get("visibility")
        score = 0.0 if visibility is None else finite_number(visibility, "landmark visibility")
        if not 0 <= score <= 1:
            raise ValueError("landmark visibility must be in 0..1")
        if coordinates == "normalized":
            x, y = x * width, y * height
        if not -width <= x <= 2 * width or not -height <= y <= 2 * height:
            raise ValueError("landmark coordinates exceed the declared image bounds")
        if score > 0:
            points[target] = (x, y)
        scores[target] = score
    return points, scores


def coco17_points(landmarks: list, width: int, height: int, coordinates: str) -> tuple[np.ndarray, np.ndarray]:
    if not isinstance(landmarks, list) or len(landmarks) != 17:
        raise ValueError("COCO input must have exactly 17 [x, y, score] landmarks")
    points = np.zeros((17, 2), dtype=np.float32)
    scores = np.zeros(17, dtype=np.float32)
    for i, joint in enumerate(landmarks):
        if not isinstance(joint, list) or len(joint) != 3:
            raise ValueError("COCO landmarks must be [x, y, score]")
        x, y, score = (finite_number(v, "COCO landmark") for v in joint)
        if not 0 <= score <= 1:
            raise ValueError("COCO score must be in 0..1")
        if coordinates == "normalized":
            x, y = x * width, y * height
        if not -width <= x <= 2 * width or not -height <= y <= 2 * height:
            raise ValueError("COCO coordinates exceed the declared image bounds")
        if score > 0:
            points[i] = (x, y)
        scores[i] = score
    return points, scores


@dataclass(frozen=True)
class ActionPoseClip:
    sample_id: str
    width: int
    height: int
    timestamps_ms: tuple[float, ...]
    track_ids: tuple[str, ...]
    keypoint: np.ndarray
    keypoint_score: np.ndarray
    quality: dict

    def mmaction_input(self) -> dict:
        # The official pipeline mutates arrays. Each inference gets a fresh copy.
        return {"frame_dir": self.sample_id, "img_shape": (self.height, self.width),
                "original_shape": (self.height, self.width), "total_frames": len(self.timestamps_ms),
                "label": -1, "start_index": 0, "modality": "Pose",
                "keypoint": self.keypoint.copy(), "keypoint_score": self.keypoint_score.copy()}

    def to_json(self) -> dict:
        return {"schema": "visionai.action_pose.v1", "sample_id": self.sample_id,
                "width": self.width, "height": self.height, "layout": "coco17", "coordinates": "pixel",
                "expected_track_ids": list(self.track_ids), "score_origin": self.quality["score_origin"],
                "quality": self.quality,
                "frames": [{"timestamp_ms": timestamp, "people": [
                    {"track_id": track_id, "landmarks": np.concatenate(
                        (self.keypoint[person, frame], self.keypoint_score[person, frame, :, None]), axis=1).tolist()}
                    for person, track_id in enumerate(self.track_ids)
                    if np.any(self.keypoint_score[person, frame] > 0)]}
                    for frame, timestamp in enumerate(self.timestamps_ms)]}


def build_action_clip(payload: dict) -> ActionPoseClip:
    if not isinstance(payload, dict):
        raise ValueError("pose input must be an object")
    schema = payload.get("schema")
    legacy = schema is None and payload.get("status") == "OK"
    if not legacy and schema != "visionai.action_pose.v1":
        raise ValueError("expected visionai.action_pose.v1 or extract_pose.py status OK output")
    if legacy and payload.get("single_person_reviewed") is not True:
        raise ValueError("untracked extractor input requires explicit single_person_reviewed=true; one detection per frame does not prove one identity")
    width = positive_dimension(payload.get("width"), "width")
    height = positive_dimension(payload.get("height"), "height")
    layout = "mediapipe33" if legacy else payload.get("layout")
    coordinates = "normalized" if legacy else payload.get("coordinates")
    if layout not in ("mediapipe33", "coco17") or coordinates not in ("normalized", "pixel"):
        raise ValueError("pose layout and coordinate units must be explicit")
    score_origin = "mediapipe_visibility" if layout == "mediapipe33" else payload.get("score_origin", "unspecified")
    if score_origin not in ("mediapipe_visibility", "pose_detector_score", "unspecified"):
        raise ValueError("unknown score_origin")
    frames = payload.get("frames")
    if not isinstance(frames, list) or not MIN_FRAMES <= len(frames) <= MAX_FRAMES:
        raise ValueError(f"need {MIN_FRAMES}..{MAX_FRAMES} real source frames; do not duplicate frames to pass this gate")
    sample_id = payload.get("sample_id")
    if not isinstance(sample_id, str) or not sample_id.strip() or len(sample_id) > 200:
        raise ValueError("sample_id must be a non-empty string of at most 200 characters")
    times = []
    converted = []
    expected = payload.get("expected_track_ids", [])
    if not isinstance(expected, list) or len(expected) > 2:
        raise ValueError("expected_track_ids must list at most two identities")
    if "expected_track_ids" in payload and not expected:
        raise ValueError("expected_track_ids, when provided, must declare one or two participants")
    track_ids = []
    for track_id in expected:
        if not isinstance(track_id, (str, int)) or isinstance(track_id, bool) or not str(track_id) or len(str(track_id)) > 100:
            raise ValueError("invalid expected track identity")
        track_id = str(track_id)
        if track_id in track_ids:
            raise ValueError("duplicate expected track identity")
        track_ids.append(track_id)
    declared_ids = frozenset(track_ids) if expected else None
    for frame in frames:
        if not isinstance(frame, dict):
            raise ValueError("frames must be objects")
        timestamp = finite_number(frame.get("timestamp_ms"), "timestamp_ms")
        if timestamp < 0 or (times and timestamp <= times[-1]):
            raise ValueError("timestamps must be non-negative and strictly increasing; split restarted cameras into separate clips")
        if times and timestamp - times[-1] > MAX_FRAME_GAP_MS:
            raise ValueError("pose clip has a frame gap above 500 ms")
        times.append(timestamp)
        people = frame.get("people")
        if not isinstance(people, list) or len(people) > 2:
            raise ValueError("STGCN++ candidate accepts at most two tracked people")
        if legacy and len(people) > 1:
            raise ValueError("untracked multi-person MediaPipe output is ambiguous; supply stable track_id values")
        row = {}
        for person in people:
            if legacy:
                track_id, landmarks = "single-person", person
            else:
                if not isinstance(person, dict):
                    raise ValueError("tracked people must be objects")
                track_id, landmarks = person.get("track_id"), person.get("landmarks")
                if not isinstance(track_id, (str, int)) or isinstance(track_id, bool):
                    raise ValueError("every person requires a stable track_id")
                track_id = str(track_id)
                if not track_id or len(track_id) > 100:
                    raise ValueError("track_id must be non-empty and at most 100 characters")
            if track_id in row:
                raise ValueError("duplicate track_id in a frame")
            if declared_ids is not None and track_id not in declared_ids:
                raise ValueError("undeclared track_id; do not hide an identity switch as another participant")
            if track_id not in track_ids:
                track_ids.append(track_id)
            if len(track_ids) > 2:
                raise ValueError("more than two identities across the clip; split by tracks instead of recycling IDs")
            converter = mediapipe_to_coco17 if layout == "mediapipe33" else coco17_points
            row[track_id] = converter(landmarks, width, height, coordinates)
        converted.append(row)
    duration = times[-1] - times[0]
    hz = 1000 * (len(times) - 1) / duration
    if hz < MIN_SAMPLE_HZ:
        raise ValueError("pose cadence below 8 Hz; the dashboard's 1 Hz posture samples are not suitable for fast action recognition")
    intervals = np.diff(times)
    median_interval = float(np.median(intervals))
    if np.any(intervals > 2.5 * median_interval) or np.any(intervals < 0.2 * median_interval):
        raise ValueError("irregular pose cadence; do not index-sample widely different time intervals as a uniform action clip")
    if not track_ids:
        raise ValueError("no tracked skeletons found")
    keypoint = np.zeros((len(track_ids), len(frames), 17, 2), dtype=np.float32)
    scores = np.zeros((len(track_ids), len(frames), 17), dtype=np.float32)
    shares = {}
    for person, track_id in enumerate(track_ids):
        visible_frames = 0
        for frame, row in enumerate(converted):
            if track_id in row:
                keypoint[person, frame], scores[person, frame] = row[track_id]
            visible_frames += int(np.count_nonzero(scores[person, frame] >= 0.3) >= MIN_VISIBLE_JOINTS)
        shares[track_id] = visible_frames / len(frames)
        if shares[track_id] < MIN_POSE_FRAME_SHARE:
            raise ValueError(f"insufficient visible skeleton frames for track {track_id}: {visible_frames}/{len(frames)}; no action claim")
    quality = {"sample_hz": hz, "source_frames": len(frames), "duration_ms": duration,
               "visible_frame_share": shares, "visibility_is_score_proxy": score_origin == "mediapipe_visibility",
               "score_origin": score_origin,
               "identity_policy": "single-person clip only" if legacy else "caller-provided stable track IDs",
               "camera_accuracy_verified": False}
    return ActionPoseClip(sample_id, width, height, tuple(times), tuple(track_ids), keypoint, scores, quality)

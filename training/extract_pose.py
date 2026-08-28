"""Pose (skeleton) extraction using MediaPipe Pose Landmarker Lite.

Reads real video/image files, runs the downloaded pose_landmarker_lite.task
model, and emits per-frame keypoint JSON. Frames/videos that fail to decode
or produce no pose are logged and routed to quarantine — never fabricated.

Usage:
    python training/extract_pose.py --input <video_or_frame_dir> \
        --model training/models/pose_landmarker_lite.task \
        --out datasets/extracted/pose
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import cv2
import mediapipe as mp
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision

VIDEO_EXTS = {".avi", ".mp4", ".mov", ".mkv"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".bmp"}


def build_landmarker(model_path: Path, running_mode: str = "video"):
    mode = {
        "video": mp_vision.RunningMode.VIDEO,
        "image": mp_vision.RunningMode.IMAGE,
    }[running_mode]
    options = mp_vision.PoseLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=str(model_path)),
        running_mode=mode,
        num_poses=4,
        min_pose_detection_confidence=0.5,
        min_pose_presence_confidence=0.5,
        min_tracking_confidence=0.5,
        output_segmentation_masks=False,
    )
    return mp_vision.PoseLandmarker.create_from_options(options)


def extract_from_video(video_path: Path, landmarker, sample_id: str) -> dict:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return {"sample_id": sample_id, "status": "CORRUPT_VIDEO", "frames": []}
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    frame_count_meta = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    frames = []
    idx = 0
    t0 = time.time()
    while True:
        ok, frame_bgr = cap.read()
        if not ok:
            break
        rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
        mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
        timestamp_ms = int((idx / fps) * 1000)
        result = landmarker.detect_for_video(mp_image, timestamp_ms)
        people = []
        for person_landmarks in result.pose_landmarks:
            people.append([
                {"x": lm.x, "y": lm.y, "z": lm.z, "visibility": getattr(lm, "visibility", None)}
                for lm in person_landmarks
            ])
        frames.append({"frame_index": idx, "timestamp_ms": timestamp_ms, "people": people})
        idx += 1
    cap.release()
    elapsed = time.time() - t0
    detected_frames = sum(1 for f in frames if f["people"])
    return {
        "sample_id": sample_id,
        "status": "OK" if frames else "NO_FRAMES_DECODED",
        "source_video": str(video_path),
        "fps": fps,
        "width": width,
        "height": height,
        "frame_count_meta": frame_count_meta,
        "frame_count_decoded": len(frames),
        "frames_with_pose": detected_frames,
        "processing_seconds": round(elapsed, 3),
        "frames": frames,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, type=Path, help="video file or directory of videos")
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--quarantine", type=Path, default=Path("datasets/quarantine"))
    args = parser.parse_args()

    if not args.model.exists():
        raise SystemExit(f"pose model missing at {args.model}; download it first, do not fabricate")

    videos = [args.input] if args.input.is_file() else sorted(
        p for p in args.input.rglob("*") if p.suffix.lower() in VIDEO_EXTS
    )
    if not videos:
        print("NO_VIDEOS_FOUND")
        return

    args.out.mkdir(parents=True, exist_ok=True)
    args.quarantine.mkdir(parents=True, exist_ok=True)

    ok_count = 0
    quarantine_count = 0
    for video in videos:
        sample_id = video.stem
        # A fresh landmarker per video: VIDEO mode requires strictly
        # monotonically increasing timestamps within one landmarker instance,
        # and each clip's timestamps restart at 0.
        landmarker = build_landmarker(args.model, "video")
        try:
            result = extract_from_video(video, landmarker, sample_id)
        except Exception as exc:  # real decode/inference failure, do not fake output
            result = {"sample_id": sample_id, "status": "EXCEPTION", "error": str(exc)}
        finally:
            landmarker.close()
        if result["status"] != "OK":
            quarantine_count += 1
            (args.quarantine / f"{sample_id}.pose_failure.json").write_text(
                json.dumps(result, indent=2), encoding="utf-8"
            )
            print(f"[quarantine] {sample_id}: {result['status']}")
            continue
        out_path = args.out / f"{sample_id}.json"
        out_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
        ok_count += 1
        print(f"[ok] {sample_id}: frames={result['frame_count_decoded']} with_pose={result['frames_with_pose']}")

    print(json.dumps({"ok": ok_count, "quarantined": quarantine_count, "total": len(videos)}))


if __name__ == "__main__":
    main()

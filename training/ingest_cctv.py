#!/usr/bin/env python
"""Ingest user-provided local CCTV video clips for golden-set annotation.

Usage:
    python training/ingest_cctv.py \
        --inputs clips/cam1.mp4 clips/cam2.mov \
        --out datasets/golden-cctv/candidates.jsonl \
        --session-id office-20260904 \
        --camera-id cam1 \
        --sample-interval-sec 2.0 \
        --max-samples-per-video 200

All footage stays local. Original files are read-only.
Outputs a JSONL of candidate frames ready for human review.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import uuid
from pathlib import Path
from typing import Optional

VIDEO_EXTENSIONS = {".mp4", ".mov", ".avi", ".mkv", ".webm"}


def _video_hash(path: Path, max_bytes: int = 65536) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(8192):
            hasher.update(chunk)
            if hasher.digest_size * 2 > max_bytes:
                break
    return hasher.hexdigest()[:16]


def _probe_video(path: Path) -> dict:
    try:
        import cv2
    except ImportError as exc:
        raise RuntimeError("OpenCV (cv2) is required for video probing: pip install opencv-python") from exc
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise ValueError(f"cannot open video: {path}")
    fps = cap.get(cv2.CAP_PROP_FPS)
    frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    duration_sec = frame_count / fps if fps > 0 else 0.0
    cap.release()
    return {
        "fps": fps,
        "frame_count": frame_count,
        "width": width,
        "height": height,
        "duration_sec": duration_sec,
    }


def _sample_timestamps(duration_sec: float, interval_sec: float, max_samples: int) -> list[float]:
    if interval_sec <= 0:
        raise ValueError("sample_interval_sec must be positive")
    timestamps = []
    t = 0.0
    while t < duration_sec and len(timestamps) < max_samples:
        timestamps.append(round(t, 3))
        t += interval_sec
    return timestamps


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", nargs="+", required=True, type=Path, help="Local video file paths")
    parser.add_argument("--out", required=True, type=Path, help="Output candidate manifest JSONL")
    parser.add_argument("--session-id", required=True, help="Recording session identifier (same for clips from same session)")
    parser.add_argument("--camera-id", help="Camera identifier (optional, can be per-input)")
    parser.add_argument("--sample-interval-sec", type=float, default=2.0, help="Temporal sampling interval in seconds")
    parser.add_argument("--max-samples-per-video", type=int, default=200, help="Maximum candidate frames per video")
    parser.add_argument("--split-hint", choices=["development", "validation", "final_test"], default="development", help="Initial split hint; final split assigned after review")
    args = parser.parse_args()

    # Validate inputs
    for p in args.inputs:
        if not p.exists() or not p.is_file():
            raise SystemExit(f"Input not found: {p}")
        if p.suffix.lower() not in VIDEO_EXTENSIONS:
            raise SystemExit(f"Unsupported video format: {p.suffix} (supported: {sorted(VIDEO_EXTENSIONS)})")

    args.out.parent.mkdir(parents=True, exist_ok=True)

    # Append mode to accumulate across multiple runs
    written = 0
    with args.out.open("a", encoding="utf-8") as out_f:
        for video_path in args.inputs:
            video_hash = _video_hash(video_path)
            video_id = f"{video_path.stem}-{video_hash}"
            probe = _probe_video(video_path)

            timestamps = _sample_timestamps(probe["duration_sec"], args.sample_interval_sec, args.max_samples_per_video)

            for frame_idx, timestamp_ms in enumerate(timestamps):
                sample_id = f"{video_id}-{frame_idx:06d}-{int(timestamp_ms):06d}"
                candidate = {
                    "schema_version": "1.0-candidate",
                    "sample_id": sample_id,
                    "split": args.split_hint,
                    "session_id": args.session_id,
                    "video_id": video_id,
                    "media_path": str(video_path.resolve()),
                    "frame_index": frame_idx,
                    "timestamp_ms": round(timestamp_ms * 1000),
                    "behavior_candidates": ["posture", "phone_use", "knife"],
                    "camera": {
                        "camera_id": args.camera_id or "unknown",
                        "view": "unknown",
                        "distance": "unknown",
                        "occlusion": "unknown",
                        "lighting": "unknown",
                    },
                    "near_duplicate_group": f"{video_id}-segment-{frame_idx // 5}",
                    "provenance": {
                        "source": "user-supplied target-camera footage",
                        "license": "owner-authorized evaluation use",
                        "usable": True,
                    },
                    "review": {
                        "status": "pending",
                    },
                    "notes": "",
                }
                out_f.write(json.dumps(candidate, ensure_ascii=False) + "\n")
                written += 1

    print(json.dumps({
        "status": "DONE",
        "candidates_written": written,
        "videos_processed": len(args.inputs),
        "output": str(args.out),
        "next_step": "review with annotation tool",
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
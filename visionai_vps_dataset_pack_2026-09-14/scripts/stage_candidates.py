#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
VIDEO_EXTS = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".m4v"}


def fast_hash(path: Path) -> str:
    size = path.stat().st_size
    h = hashlib.sha256(str(size).encode())
    with path.open("rb") as f:
        h.update(f.read(2 * 1024 * 1024))
        if size > 4 * 1024 * 1024:
            f.seek(max(0, size - 2 * 1024 * 1024))
            h.update(f.read(2 * 1024 * 1024))
    return h.hexdigest()[:16]


def video_duration_ms(path: Path) -> float:
    import cv2
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise ValueError(f"cannot open video: {path}")
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS))
        frames = float(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        return frames / fps * 1000.0 if fps > 0 and frames > 0 else 0.0
    finally:
        cap.release()


def times(duration_ms: float, interval_sec: float, max_samples: int) -> list[int]:
    if duration_ms <= 0:
        return [0]
    interval = max(0.1, interval_sec) * 1000.0
    start = min(duration_ms * 0.10, interval / 2)
    out = []
    t = start
    while t < duration_ms and len(out) < max_samples:
        out.append(round(t))
        t += interval
    return out or [round(duration_ms / 2)]


def main() -> int:
    p = argparse.ArgumentParser(description="Create LocateAnything proposal candidates without writing ground truth.")
    p.add_argument("--registry", type=Path, required=True)
    p.add_argument("--source", required=True)
    p.add_argument("--input-root", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--sample-interval-sec", type=float, default=1.0)
    p.add_argument("--max-samples-per-video", type=int, default=12)
    args = p.parse_args()

    reg = json.loads(args.registry.read_text(encoding="utf-8"))
    source = next((x for x in reg["sources"] if x["id"] == args.source), None)
    if source is None:
        raise SystemExit(f"unknown source {args.source}")
    if not args.input_root.exists():
        raise SystemExit(f"missing input root: {args.input_root}")

    media = sorted(
        p for p in args.input_root.rglob("*")
        if p.is_file() and p.suffix.lower() in IMAGE_EXTS | VIDEO_EXTS
    )
    args.out.parent.mkdir(parents=True, exist_ok=True)
    written = 0

    with args.out.open("w", encoding="utf-8") as out:
        for path in media:
            h = fast_hash(path)
            source_label = path.parent.name if args.source == "sphar-permissive" else None
            if path.suffix.lower() in IMAGE_EXTS:
                ts = [0]
            else:
                try:
                    ts = times(video_duration_ms(path), args.sample_interval_sec, args.max_samples_per_video)
                except Exception as exc:
                    print(f"[WARN] {path}: {exc}")
                    continue

            for i, timestamp_ms in enumerate(ts):
                record = {
                    "schema_version": "1.0-vps-pack-candidate",
                    "sample_id": f"{args.source}-{h}-{i:04d}-{timestamp_ms:08d}",
                    "split": "development",
                    "session_id": f"external-{args.source}",
                    "video_id": f"{path.stem}-{h}",
                    "media_path": str(path.resolve()),
                    "frame_index": i,
                    "timestamp_ms": timestamp_ms,
                    "behavior_candidates": source["recommended_tasks"],
                    "source_label": source_label,
                    "source_label_is_ground_truth": False,
                    "teacher_policy": {
                        "proposal_only": True,
                        "human_review_required": True,
                        "may_write_ground_truth": False
                    },
                    "near_duplicate_group": f"{path.stem}-{h}",
                    "provenance": {
                        "source_id": args.source,
                        "source_name": source["name"],
                        "github": source["github"],
                        "license": source["license"],
                        "commercial_policy": source["commercial_policy"]
                    },
                    "review": {"status": "pending"},
                    "notes": "Teacher candidate only. Preserve official annotations separately."
                }
                if "ground_truth" in record:
                    raise AssertionError("candidate must not contain ground_truth")
                out.write(json.dumps(record, ensure_ascii=False) + "\n")
                written += 1

    print(json.dumps({"status": "DONE", "media_files": len(media), "candidates": written, "out": str(args.out)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

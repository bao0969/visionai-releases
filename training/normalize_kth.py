"""Quality checks + normalized metadata builder for KTH-derived samples.

Reads the per-video metadata.jsonl produced by ingest_kth.py, verifies each
media file actually decodes with OpenCV, extracts fps/frame_count/width/
height/duration, computes a SHA-256 checksum, and writes an enriched
metadata JSONL (datasets/metadata/kth.normalized.jsonl). Corrupt/zero-byte/
unreadable files are logged to datasets/quarantine and dropped.

Usage:
    python training/normalize_kth.py --in datasets/metadata/kth.raw.jsonl \
        --out datasets/metadata/kth.normalized.jsonl
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import cv2


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def probe_video(path: Path) -> dict | None:
    if not path.exists() or path.stat().st_size == 0:
        return None
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        cap.release()
        return None
    fps = cap.get(cv2.CAP_PROP_FPS) or 0.0
    frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    ok, _ = cap.read()
    cap.release()
    if not ok or fps <= 0 or frame_count <= 0 or width <= 0 or height <= 0:
        return None
    return {
        "fps": fps, "frame_count": frame_count, "width": width, "height": height,
        "duration": round(frame_count / fps, 3) if fps else None,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--in", dest="inp", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--quarantine", type=Path, default=Path("datasets/quarantine"))
    args = parser.parse_args()

    args.quarantine.mkdir(parents=True, exist_ok=True)
    args.out.parent.mkdir(parents=True, exist_ok=True)

    kept = 0
    dropped = 0
    with open(args.out, "w", encoding="utf-8") as out_f:
        for line in args.inp.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            rec = json.loads(line)
            media_path = Path(rec["media_path"])
            probe = probe_video(media_path)
            if probe is None:
                dropped += 1
                (args.quarantine / f"{rec['sample_id']}.corrupt.json").write_text(
                    json.dumps({**rec, "quarantine_reason": "unreadable/zero-byte/invalid video"}, indent=2),
                    encoding="utf-8",
                )
                continue
            rec.update(probe)
            rec["checksum"] = sha256_of(media_path)
            rec["file_size_bytes"] = media_path.stat().st_size
            out_f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            kept += 1

    print(json.dumps({"kept": kept, "dropped_corrupt": dropped}))


if __name__ == "__main__":
    main()

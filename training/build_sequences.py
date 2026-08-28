"""Convert per-frame MediaPipe pose JSON (from extract_pose.py) into fixed-
length temporal sequences with a flat keypoint feature vector, for a
lightweight temporal behavior classifier (Section 9 of spec).

Each sequence sample: track_id (single-person clip -> track 0), pose
keypoints per frame (33 landmarks x [x,y,z,visibility]), bbox derived from
landmark extent, timestamps, and the behavior label carried over from the
source metadata record.

Frames with no detected person are represented with a masked/zero vector
and flagged so the classifier can down-weight or discard them.

Usage:
    python training/build_sequences.py --pose-dir datasets/extracted/pose \
        --metadata datasets/metadata/kth.normalized.jsonl \
        --window 32 --stride 16 \
        --out datasets/prepared/pose/sequences.jsonl
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

NUM_LANDMARKS = 33


def flatten_person(landmarks: list[dict]) -> list[float]:
    out = []
    for lm in landmarks:
        out.extend([lm["x"], lm["y"], lm["z"], lm.get("visibility") or 0.0])
    return out


def zero_vector() -> list[float]:
    return [0.0] * (NUM_LANDMARKS * 4)


def bbox_from_landmarks(landmarks: list[dict]) -> list[float]:
    xs = [lm["x"] for lm in landmarks]
    ys = [lm["y"] for lm in landmarks]
    return [min(xs), min(ys), max(xs), max(ys)]


def windows(frames: list[dict], window: int, stride: int):
    for start in range(0, max(len(frames) - window + 1, 1), stride):
        chunk = frames[start:start + window]
        if len(chunk) == window:
            yield start, chunk


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pose-dir", required=True, type=Path)
    parser.add_argument("--metadata", required=True, type=Path)
    parser.add_argument("--window", type=int, default=32)
    parser.add_argument("--stride", type=int, default=16)
    parser.add_argument("--min-pose-coverage", type=float, default=0.3,
                         help="Minimum fraction of frames in a window that must have a detected pose")
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()

    label_by_sample = {}
    for line in args.metadata.read_text(encoding="utf-8").splitlines():
        if line.strip():
            rec = json.loads(line)
            label_by_sample[rec["sample_id"]] = rec

    args.out.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    skipped_low_coverage = 0
    skipped_no_label = 0
    with open(args.out, "w", encoding="utf-8") as out_f:
        for pose_file in sorted(args.pose_dir.glob("*.json")):
            sample_id = pose_file.stem
            meta = label_by_sample.get(sample_id)
            if meta is None:
                skipped_no_label += 1
                continue
            pose_doc = json.loads(pose_file.read_text(encoding="utf-8"))
            frames = pose_doc["frames"]
            for start, chunk in windows(frames, args.window, args.stride):
                covered = sum(1 for f in chunk if f["people"])
                coverage = covered / len(chunk)
                if coverage < args.min_pose_coverage:
                    skipped_low_coverage += 1
                    continue
                keypoints = []
                bboxes = []
                for f in chunk:
                    if f["people"]:
                        keypoints.append(flatten_person(f["people"][0]))
                        bboxes.append(bbox_from_landmarks(f["people"][0]))
                    else:
                        keypoints.append(zero_vector())
                        bboxes.append(None)
                seq = {
                    "sequence_id": f"{sample_id}_w{start}",
                    "sample_id": sample_id,
                    "track_id": 0,
                    "person_id": meta.get("person_id"),
                    "session_id": meta.get("session_id"),
                    "source": meta.get("source"),
                    "source_label": meta.get("source_label"),
                    "visionai_label": meta.get("visionai_label"),
                    "window_start_frame": start,
                    "window_size": args.window,
                    "fps": pose_doc.get("fps"),
                    "pose_coverage": round(coverage, 3),
                    "keypoints": keypoints,
                    "bboxes": bboxes,
                    "timestamps_ms": [f["timestamp_ms"] for f in chunk],
                }
                out_f.write(json.dumps(seq, ensure_ascii=False) + "\n")
                written += 1

    print(json.dumps({
        "sequences_written": written,
        "skipped_low_pose_coverage": skipped_low_coverage,
        "skipped_no_label": skipped_no_label,
    }))


if __name__ == "__main__":
    main()

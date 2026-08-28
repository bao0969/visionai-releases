"""Ingest AVA v2.2 action annotations (real, downloaded CSV inside
ava_v2.2.zip) for the behavior-relevant subset of AVA's 80 action classes.
Annotation-only: AVA source video is a curated list of YouTube movie clips,
so this does not download video bytes (would require per-clip YouTube
fetch + per-title license review). It produces person-box + action_id +
timestamp + video_id metadata mapped to the VisionAI taxonomy, preserving
source_label, ready for a later on-demand clip-download step if the user
wants that video coverage.

Usage:
    python training/ingest_ava.py --zip datasets/external/ava/ava/ava_v2.2.zip \
        --split train --out datasets/metadata/ava.train.jsonl
"""
from __future__ import annotations

import argparse
import json
import zipfile
from pathlib import Path

# AVA label_id -> (visionai_label, ava name) for the subset relevant to VisionAI
LABEL_MAP = {
    9: ("fighting", "martial art"),
    15: ("calling_phone", "answer phone"),
    34: ("hard-negatives", "hit (an object)"),  # hitting an object != fighting a person
    35: ("hard-negatives", "kick (an object)"),
    46: ("hard-negatives", "push (an object)"),
    57: ("using_phone", "text on/look at a cellphone"),
    64: ("fighting", "fight/hit (a person)"),
    66: ("hard-negatives", "grab (a person)"),  # ambiguous: could be fighting or assist; treat as hard-negative until reviewed
    71: ("fighting", "kick (a person)"),
    76: ("fighting", "push (another person)"),
    1: ("bending", "bend/bow (at the waist)"),
    10: ("running", "run/jog"),
    11: ("sitting", "sit"),
    12: ("standing", "stand"),
    14: ("walking", "walk"),
}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--zip", required=True, type=Path)
    parser.add_argument("--split", choices=["train", "val"], default="train")
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()

    csv_name = f"ava_{args.split}_v2.2.csv"
    args.out.parent.mkdir(parents=True, exist_ok=True)

    written = 0
    counts: dict[str, int] = {}
    with zipfile.ZipFile(args.zip) as zf, args.out.open("w", encoding="utf-8") as out_f:
        with zf.open(csv_name) as f:
            for line in f:
                parts = line.decode("utf-8").strip().split(",")
                if len(parts) != 8:
                    continue
                video_id, timestamp, x1, y1, x2, y2, action_id, person_id = parts
                action_id = int(action_id)
                mapping = LABEL_MAP.get(action_id)
                if mapping is None:
                    continue
                visionai_label, source_label = mapping
                rec = {
                    "sample_id": f"ava_{video_id}_{timestamp}_{person_id}_{action_id}_{written}",
                    "source": "ava-v2.2",
                    "source_dataset": "AVA Actions v2.2",
                    "source_label": source_label,
                    "source_label_id": action_id,
                    "visionai_label": visionai_label,
                    "video_id": video_id,
                    "person_id": f"{video_id}_{person_id}",
                    "timestamp_s": int(timestamp),
                    "bbox_normalized": {"x_min": float(x1), "y_min": float(y1), "x_max": float(x2), "y_max": float(y2)},
                    "media_type": "video_clip_annotation",
                    "media_path": None,
                    "license": "AVA Actions dataset license (research use); underlying clips are YouTube videos, not redistributed",
                    "review_status": "unreviewed",
                    "split_hint": args.split,
                    "notes": "Annotation-only ingest; video frame bytes not downloaded (YouTube source, per-clip ToS review required before fetch).",
                }
                out_f.write(json.dumps(rec, ensure_ascii=False) + "\n")
                counts[visionai_label] = counts.get(visionai_label, 0) + 1
                written += 1

    print(json.dumps({"status": "DONE" if written else "INSUFFICIENT_DATA", "rows_written": written, "counts": counts}))


if __name__ == "__main__":
    main()

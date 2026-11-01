"""Copy CAUCAFall clips into behavior-dataset/ with a subject-level split.

CAUCAFall v4 (Mendeley doi:10.17632/7w7fccy7ky.4) has ten subjects, each doing
the same ten activities once in front of one HIKVISION IR camera. Each clip is
copied byte for byte. The per-frame YOLO label files (class 0 = no fall,
1 = fall) give the first fall frame, which is recorded so a trainer can cut
pre-fall context from the fall itself. A subject goes wholly to one split.

Usage:
    python training/ingest_caucafall.py --cauca datasets/external/caucafall --out behavior-dataset
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import shutil
from collections import Counter
from pathlib import Path

from training.public_action_splits import assign_group_splits, split_summary

ACTIVITY_TO_VISIONAI = {
    "Fall backwards": "falling",
    "Fall forward": "falling",
    "Fall left": "falling",
    "Fall right": "falling",
    "Fall sitting": "falling",
    # Going down on purpose, or a sudden vertical move, is not a fall.
    "Kneel": "hard-negatives",
    "Hop": "hard-negatives",
    "Pick up object": "bending",
    "Sit down": "sitting_down",
    "Walk": "walking",
}
SUBJECT_RE = re.compile(r"^Subject\.(\d+)$")
SEED = "visionai-caucafall-v1"
# Ten interchangeable subjects: 6/2/2, the same 60/20/20 as train_fall_r3d18_v2.
RATIOS = (0.6, 0.2, 0.2)


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def frame_labels(folder: Path) -> list[int]:
    """Per-frame class in frame order; classes.txt is the label legend, not a frame."""
    labels = []
    for txt in sorted(folder.glob("*.txt")):
        if txt.name == "classes.txt":
            continue
        tokens = txt.read_text(encoding="utf-8").split()
        labels.append(int(tokens[0]) if tokens else -1)
    return labels


def video_fps(path: Path) -> float:
    import cv2

    capture = cv2.VideoCapture(str(path))
    try:
        fps = float(capture.get(cv2.CAP_PROP_FPS)) if capture.isOpened() else 0.0
    finally:
        capture.release()
    if not math.isfinite(fps) or fps <= 0:
        raise ValueError(f"cannot determine annotation timing: {path}")
    return fps


def build_records(cauca: Path, out_root: Path) -> list[dict]:
    root = cauca / "files" / "CAUCAFall"
    records = []
    for subject_dir in sorted(root.iterdir()):
        m = SUBJECT_RE.match(subject_dir.name)
        if not m:
            continue
        subject = int(m.group(1))
        for activity_dir in sorted(p for p in subject_dir.iterdir() if p.is_dir()):
            label = ACTIVITY_TO_VISIONAI.get(activity_dir.name)
            videos = sorted(activity_dir.glob("*.avi"))
            if label is None or len(videos) != 1:
                raise ValueError(f"unexpected CAUCAFall folder: {activity_dir}")
            labels = frame_labels(activity_dir)
            fall_frames = [i for i, value in enumerate(labels) if value == 1]
            if not labels or (label == "falling" and not fall_frames):
                raise ValueError(f"missing fall/frame annotations: {activity_dir}")
            fps = video_fps(videos[0])
            activity = "".join(word.capitalize() for word in activity_dir.name.split())
            sample_id = f"caucafall.S{subject:02d}.{activity}"
            records.append({
                "sample_id": sample_id,
                "source": "caucafall",
                "source_dataset": "CAUCAFall v4",
                "source_url": "https://data.mendeley.com/datasets/7w7fccy7ky/4",
                "source_label": activity_dir.name,
                "visionai_label": label,
                "hard_negative": label == "hard-negatives",
                "media_path": f"{out_root.name}/{label}/{sample_id}.avi",
                "media_type": "video",
                "source_video": f"datasets/external/caucafall/files/CAUCAFall/{subject_dir.name}/{activity_dir.name}/{videos[0].name}",
                "person_id": f"caucafall-subject-{subject}",
                "session_id": f"caucafall-subject-{subject}",
                "camera_id": "caucafall-hikvision-ir",
                "track_id": "1",
                "labelled_frames": len(labels),
                "first_fall_frame": fall_frames[0] if fall_frames else None,
                "first_fall_s": fall_frames[0] / fps if fall_frames else None,
                "fps": fps,
                "fall_frames": len(fall_frames),
                "split_group": f"subject-{subject}",
                "license": "CC BY 4.0 (CAUCAFall, Universidad del Cauca); attribution required",
                "review_status": "unreviewed_public_dataset",
                "notes": "Staged single-person activities in one room; not the deployment camera.",
                "_source_path": str(videos[0]),
            })
    return records


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cauca", type=Path, default=Path("datasets/external/caucafall"))
    parser.add_argument("--out", type=Path, default=Path("behavior-dataset"))
    args = parser.parse_args(argv)

    records = build_records(args.cauca, args.out)
    groups: dict[str, Counter] = {}
    for record in records:
        groups.setdefault(record["split_group"], Counter())[record["visionai_label"]] += 1
    assignment = assign_group_splits(groups, SEED, RATIOS)
    for record in records:
        record["split"] = assignment[record["split_group"]]
        source = Path(record.pop("_source_path"))
        target = args.out / record["visionai_label"] / f"{record['sample_id']}.avi"
        target.parent.mkdir(parents=True, exist_ok=True)
        digest = sha256(source)
        if not target.exists() or sha256(target) != digest:
            shutil.copyfile(source, target)
        record["checksum"] = digest
        record["file_size_bytes"] = target.stat().st_size

    summary = split_summary(records)
    summary.update({"source": "caucafall", "seed": SEED, "samples": len(records)})
    manifests = args.out / "manifests"
    manifests.mkdir(parents=True, exist_ok=True)
    with (manifests / "caucafall.jsonl").open("w", encoding="utf-8") as f:
        for record in records:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")
    (manifests / "caucafall.summary.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")
    print(json.dumps({k: summary[k] for k in ("samples", "per_split_label", "groups", "leakage_check")}, indent=1))
    return 0 if summary["leakage_check"] == "PASSED" else 2


if __name__ == "__main__":
    raise SystemExit(main())

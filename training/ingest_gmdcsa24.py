"""Register GMDCSA-24 fall and daily-activity clips under behavior-dataset/.

GMDCSA-24 (github.com/ekramalam/GMDCSA24-A-Dataset-for-Human-Fall-Detection-in-Videos,
MIT) has four subjects, each with a ``Fall/`` and an ``ADL/`` folder of short
clips and a CSV whose last column lists timed segments such as
``Falling (SW)[3.4 to 6]; Sitting[0 to 3.4]``. Fall clips go to ``falling`` and
keep their segments, so a trainer can tell the seconds before the fall from the
fall itself; ADL clips (sitting, sleeping on a bed, walking, reading, ...) go to
``normal``. The split is by subject, the only independence the dataset offers.

Usage:
    python training/ingest_gmdcsa24.py --gmdcsa datasets/external/gmdcsa24 --out behavior-dataset
"""
from __future__ import annotations

import argparse
import csv
import json
import re
from collections import Counter
from pathlib import Path

from training.ingest_sphar import place, sha256
from training.public_action_splits import assign_group_splits, split_summary

SEED = "visionai-gmdcsa24-v1"
RATIOS = (0.5, 0.25, 0.25)
SEGMENT_RE = re.compile(
    r"(Fall(?:ing)?\s*\((?:FW|BW|SW)\)?|Sitting|Standing|Walking|Sleeping|Reading|Drinking|Eating|Exercising|Writing)"
    r"\s*\[\s*([\d.]+)\s*to\s*([\d.]+)")
FOLDER_TO_LABEL = {"Fall": "falling", "ADL": "normal"}


def parse_segments(text: str) -> list[dict]:
    """Timed segments of one CSV row; a fall is any `Fall`/`Falling` direction."""
    segments = []
    for name, start, end in SEGMENT_RE.findall(text):
        kind = "falling" if name.lower().startswith("fall") else name.lower()
        direction = re.search(r"(FW|BW|SW)", name)
        segments.append({"label": kind, "direction": direction.group(1) if direction else None,
                         "start_s": float(start), "end_s": float(end)})
    return sorted(segments, key=lambda s: s["start_s"])


def read_rows(csv_path: Path) -> dict[str, list[dict]]:
    rows = {}
    with csv_path.open(encoding="utf-8", errors="replace", newline="") as f:
        reader = csv.reader(f)
        next(reader, None)
        for row in reader:
            if row and row[0].strip().endswith(".mp4"):
                rows[row[0].strip()] = parse_segments(",".join(row[1:]))
    return rows


def plan(gmdcsa: Path, out_root: Path) -> tuple[list[dict], Counter]:
    records, skipped = [], Counter()
    for subject_dir in sorted(p for p in gmdcsa.glob("Subject *") if p.is_dir()):
        subject = int(subject_dir.name.split()[-1])
        for folder, label in FOLDER_TO_LABEL.items():
            rows = read_rows(subject_dir / f"{folder}.csv")
            for video in sorted((subject_dir / folder).glob("*.mp4")):
                segments = rows.get(video.name)
                if segments is None:
                    skipped["no_csv_row"] += 1
                    continue
                falls = [s for s in segments if s["label"] == "falling"]
                if label == "falling" and not falls:
                    skipped["fall_clip_without_fall_segment"] += 1
                    continue
                sample_id = f"gmdcsa24.s{subject}.{folder.lower()}.{video.stem}"
                records.append({
                    "sample_id": sample_id,
                    "source": "gmdcsa24",
                    "source_dataset": "GMDCSA-24",
                    "source_url": "https://github.com/ekramalam/GMDCSA24-A-Dataset-for-Human-Fall-Detection-in-Videos",
                    "source_label": "; ".join(s["label"] for s in segments) or folder.lower(),
                    "visionai_label": label,
                    "hard_negative": False,
                    "media_path": f"{out_root.name}/{label}/{sample_id}.mp4",
                    "media_type": "video",
                    "source_video": str(video.relative_to(gmdcsa)),
                    "segments": segments,
                    "first_fall_s": falls[0]["start_s"] if falls else None,
                    "session_id": f"gmdcsa24-subject{subject}",
                    "camera_id": "gmdcsa24",
                    "split_group": f"gmdcsa24-subject{subject}",
                    "trainable": True,
                    "license": "MIT (GMDCSA-24 repository); cite Alam et al. 2024",
                    "review_status": "unreviewed_public_dataset",
                    "notes": "Staged indoor falls, one room; not the deployment camera.",
                    "_source_path": str(video),
                })
    return records, skipped


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gmdcsa", type=Path, default=Path("datasets/external/gmdcsa24"))
    parser.add_argument("--out", type=Path, default=Path("behavior-dataset"))
    parser.add_argument("--plan-only", action="store_true")
    args = parser.parse_args(argv)

    records, skipped = plan(args.gmdcsa, args.out)
    group_counts: dict[str, Counter] = {}
    for record in records:
        group_counts.setdefault(record["split_group"], Counter())[record["visionai_label"]] += 1
    assignment = assign_group_splits(group_counts, SEED, RATIOS)
    for record in records:
        record["split"] = assignment[record["split_group"]]
        if not args.plan_only:
            target = args.out / record["visionai_label"] / f"{record['sample_id']}.mp4"
            place(Path(record["_source_path"]), target)
            record["checksum"] = sha256(target)
            record["file_size_bytes"] = target.stat().st_size
        del record["_source_path"]
    summary = split_summary(records)
    summary.update({"source": "gmdcsa24", "seed": SEED, "samples": len(records), "skipped": dict(skipped)})
    if not args.plan_only:
        manifests = args.out / "manifests"
        manifests.mkdir(parents=True, exist_ok=True)
        with (manifests / "gmdcsa24.jsonl").open("w", encoding="utf-8") as f:
            for record in records:
                f.write(json.dumps(record, ensure_ascii=False) + "\n")
        (manifests / "gmdcsa24.summary.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")
    print(json.dumps({k: summary[k] for k in ("samples", "skipped", "per_split_label", "groups", "leakage_check")},
                     indent=1))
    return 0 if summary["leakage_check"] == "PASSED" else 2


if __name__ == "__main__":
    raise SystemExit(main())

"""Register publisher-verified Running Posture videos, with numbered-runner group splits.

Only RunnerN files have a stable, repeated participant identifier. Named and
IMG files are benchmark-only: no invented identity mapping across recordings.
Dataset: Ian Chester Tabumpama, doi:10.17632/9cr3fjhrzy.1, CC BY 4.0.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from collections import Counter
from pathlib import Path

from training.public_action_splits import assign_group_splits, split_summary

RUNNER = re.compile(r"^Runner(\d+)(?=\D|$)", re.IGNORECASE)


def participant_group(filename: str) -> str | None:
    match = RUNNER.match(filename)
    return f"running-posture-runner-{int(match.group(1))}" if match else None


def build_records(source: Path, root: Path) -> list[dict]:
    rows = json.loads((source / "file-manifest.json").read_text(encoding="utf-8"))
    records = []
    groups = {}
    for row in rows:
        media = source / "files" / f"{row['id']}.mov"
        digest = hashlib.sha256(media.read_bytes()).hexdigest()
        if digest != row["content_details"]["sha256_hash"]:
            raise ValueError(f"publisher hash mismatch: {row['filename']}")
        group = participant_group(row["filename"])
        if group:
            groups.setdefault(group, Counter())["running"] += 1
        records.append({
            "sample_id": f"running-posture.{row['id']}", "source": "running-posture",
            "source_dataset": "Running Posture Analysis v1", "source_url": "https://doi.org/10.17632/9cr3fjhrzy.1",
            "source_label": "running 8-13 km/h", "source_filename": row["filename"],
            "visionai_label": "running", "media_path": media.relative_to(root).as_posix(),
            "media_type": "video", "checksum": digest, "file_size_bytes": media.stat().st_size,
            "split_group": group or "running-posture-identity-unresolved", "trainable": group is not None,
            "person_id": group, "license": "CC BY 4.0; Ian Chester Tabumpama",
            "review_status": "unreviewed_public_dataset",
            "notes": "Treadmill footage. Filename IDs group repeats; identity across naming families is unknown.",
        })
    assignment = assign_group_splits(groups, "visionai-running-posture-v1", (0.6, 0.2, 0.2))
    for row in records:
        row["split"] = assignment[row["split_group"]] if row["trainable"] else "benchmark"
    return records


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=Path("datasets/external/running-posture"))
    parser.add_argument("--root", type=Path, default=Path.cwd())
    parser.add_argument("--out", type=Path, default=Path("behavior-dataset/manifests/running-posture.jsonl"))
    args = parser.parse_args(argv)
    records = build_records(args.source.resolve(), args.root.resolve())
    summary = split_summary([r for r in records if r["trainable"]])
    summary.update({"source": "running-posture", "clips": len(records),
                    "benchmark_only": sum(not r["trainable"] for r in records)})
    if summary["leakage_check"] != "PASSED":
        raise ValueError("participant group leakage")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text("".join(json.dumps(r) + "\n" for r in records), encoding="utf-8")
    args.out.with_suffix(".summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

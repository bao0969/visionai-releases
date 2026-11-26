"""Register the figshare "Video-Based Fall Detection Dataset with 2017 Activities
from 29 Subjects" (https://figshare.com/articles/dataset/28596332, CC BY 4.0).

VideoDataset/<Fall|ADL>/SBJ_<s>_LOC<l>/ACT<a>_<view>_<trial>/<timestamp>.mp4,
~1.9 s clips cut around the action, 1920x1080. ACT1-12 are falls, ACT13-25 ADL.
The dataset ships no activity names; the controlled descents used in
reports/fall-descent-20261126.md were identified from contact sheets:
ACT16 sit down on a stool, ACT18 pick up an object, ACT19 crouch down to the
floor, ACT20 get up from sitting on the floor (reversed in time = lowering
oneself to the floor; synthetic, reported separately). View letters F/L/B/R are
the subject's orientation to the camera.

    python -m training.ingest_figshare29
"""
from __future__ import annotations

import json
import re
from pathlib import Path

SRC = Path("datasets/external/figshare-fall29/VideoDataset")
OUT = Path("behavior-dataset/manifests-sealed/figshare29.jsonl")


def main() -> int:
    rows = []
    for f in sorted(SRC.glob("*/SBJ_*/ACT*_*_*/*.mp4")):
        kind, subject, folder = f.parts[-4], f.parts[-3], f.parts[-2]
        m = re.match(r"ACT(\d+)_([A-Z])_(\d+)", folder)
        if not m:
            continue
        act, view, trial = int(m.group(1)), m.group(2), int(m.group(3))
        rows.append({
            "sample_id": f"figshare29.{subject}.{folder}.{f.stem}", "source": "figshare29",
            "source_dataset": "Video-Based Fall Detection Dataset, 2017 activities, 29 subjects (figshare 28596332)",
            "source_url": "https://figshare.com/articles/dataset/28596332", "source_label": f"ACT{act}",
            "visionai_label": "falling" if kind == "Fall" else "normal", "media_path": f.as_posix(), "media_type": "video",
            "person_id": subject.rsplit("_", 1)[0], "camera_view": view, "trial": trial, "split": "descent",
            "license": "CC BY 4.0",
        })
    OUT.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    print(json.dumps({"clips": len(rows), "falls": sum(r["visionai_label"] == "falling" for r in rows),
                      "subjects": len({r["person_id"] for r in rows})}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

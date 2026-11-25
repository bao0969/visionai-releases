"""Register the extra public fall sources for the sealed fall protocol.

See reports/fall-sealed-protocol-20261125.md. Media stay where they were
downloaded (datasets/external/...); manifests point at them, one JSON line per
clip in the behavior-dataset manifest format.

- shreeya: Shreeya Tapaswi et al., Fall-Detection-Dataset (GitHub, CC BY 4.0),
  59 fall clips. Groups are recording sessions (same date and starting-posture
  folder, consecutive file times < 120 s apart), assigned 50/20/30 to
  train/val/test with a fixed seed. No person ids exist, so one actor can be in
  several groups.
- urfall: UR Fall Detection (CC BY-NC-SA 4.0), camera 0 only: 30 falls, 40 ADL.
  Evaluation only (split "test").
- falldb: FALL DATABASE (Zenodo 3886586, research use only): evaluation only.
- ubsuitfall: UB-SuitFall (Zenodo 23884437, CC BY-NC-SA 4.0), 2 subjects in an
  age-simulation suit, frontal (CCTV-A) and lateral (CCTV-B) cameras, 60 fall
  and 48 ADL recordings. Evaluation only (split "test"); pre-registered in
  reports/fall-box-protocol-20261126.md. Videos unzipped to
  datasets/external/ubsuitfall/<S0x>/<CCTV-x>/ActivityXTrialY.mp4, labels
  (S0x/fall_labels.csv) from https://github.com/BaboonBongo/UB-SuitFall.

Usage:
    python -m training.ingest_fall_sources shreeya
    python -m training.ingest_fall_sources urfall
    python -m training.ingest_fall_sources falldb
    python -m training.ingest_fall_sources ubsuitfall
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
import re
from datetime import datetime
from pathlib import Path

GAP_S = 120
SEED = "visionai-shreeya-sealed-v1"


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def shreeya_groups(files: list[Path]) -> dict[Path, str]:
    """Session groups: same date and folder, consecutive files < GAP_S apart."""
    stamp = re.compile(r"video_(\d{8})_(\d{6})")
    keyed = []
    for f in files:
        m = stamp.search(f.name)
        if not m:
            raise ValueError(f"unexpected Shreeya file name: {f}")
        keyed.append((f.parent.name, datetime.strptime(m.group(1) + m.group(2), "%Y%m%d%H%M%S"), f))
    keyed.sort()
    groups: dict[Path, str] = {}
    current, last = None, None
    for folder, at, f in keyed:
        if current is None or current[0] != folder or current[1] != at.date() or (at - last).total_seconds() >= GAP_S:
            current = (folder, at.date(), at.strftime("%H%M%S"))
        groups[f] = f"shreeya-{folder.lower()}-{current[1].isoformat()}-{current[2]}"
        last = at
    return groups


def assign(groups: list[str], ratios=(0.5, 0.2, 0.3)) -> dict[str, str]:
    """Deterministic shuffle, then fill train/val/test by group count."""
    ordered = sorted(set(groups))
    random.Random(SEED).shuffle(ordered)
    n = len(ordered)
    n_test = max(1, round(ratios[2] * n))
    n_val = max(1, round(ratios[1] * n))
    out = {}
    for i, g in enumerate(ordered):
        out[g] = "test" if i < n_test else "val" if i < n_test + n_val else "train"
    return out


def shreeya(root: Path, src: Path) -> list[dict]:
    files = sorted(p for p in src.glob("*/*.mp4"))
    groups = shreeya_groups(files)
    by_group = assign(list(groups.values()))
    records = []
    for f in files:
        g = groups[f]
        records.append({
            "sample_id": f"shreeya.{f.parent.name.lower()}.{f.stem}",
            "source": "shreeya-fall", "source_dataset": "Fall-Detection-Dataset (Shreeya Tapaswi et al.)",
            "source_url": "https://github.com/ShreeyaTapaswi/Fall-Detection-Dataset",
            "source_label": f"fall from {f.parent.name.lower()}", "visionai_label": "falling",
            "media_path": f.relative_to(root).as_posix(), "media_type": "video", "checksum": sha256(f),
            "split_group": g, "split": by_group[g], "person_id": None,
            "license": "CC BY 4.0; Shreeya Tapaswi, Samruddhi Lakare, Vedant Karne, Yash Vidhate",
            "first_fall_s": None, "onset": "estimated-from-pose (train/val only)",
            "notes": "Whole clip is one staged fall; no frame labels; actors may recur across groups.",
        })
    return records


def urfall_onsets(src: Path) -> dict[str, float]:
    """First frame labelled 0 ("falling", between -1 not lying and 1 lying) in
    the published urfall-cam0-falls.csv, at the 30 fps the sequences use."""
    onsets: dict[str, float] = {}
    path = src / "urfall-cam0-falls.csv"
    if not path.exists():
        return onsets
    for line in path.read_text(encoding="utf-8").splitlines():
        parts = line.split(",")
        if len(parts) > 2 and parts[2].strip() == "0" and parts[0] not in onsets:
            onsets[parts[0]] = round((int(parts[1]) - 1) / 30.0, 3)
    return onsets


def urfall(root: Path, src: Path) -> list[dict]:
    onsets = urfall_onsets(src)
    records = []
    # The published mp4 is depth | RGB side by side; rgb/ holds the right half
    # (ffmpeg -vf crop=iw/2:ih:iw/2:0), which is what the camera would see.
    for f in sorted((src / "rgb").glob("*-cam0.mp4")):
        kind = "falling" if f.name.startswith("fall-") else "normal"
        records.append({
            "sample_id": f"urfall.{f.stem}", "source": "urfall", "source_dataset": "UR Fall Detection Dataset (camera 0)",
            "source_url": "https://fenix.ur.edu.pl/mkepski/ds/uf.html", "source_label": "fall" if kind == "falling" else "ADL",
            "visionai_label": kind, "media_path": f.relative_to(root).as_posix(), "media_type": "video",
            "checksum": sha256(f), "split_group": "urfall", "split": "test", "trainable": False,
            "license": "CC BY-NC-SA 4.0 (evaluation only here)",
            "first_fall_s": onsets.get(f.stem.replace("-cam0", "")) if kind == "falling" else None,
            "notes": "RGB half of the published depth|RGB mp4 (cropped with ffmpeg, no re-scaling).",
        })
    return records


def falldb(root: Path, src: Path) -> list[dict]:
    records = []
    for f in sorted(p for p in src.rglob("*") if p.suffix.lower() in {".avi", ".mp4", ".mpg", ".mov", ".wmv"}):
        name = f.as_posix().lower()
        kind = "falling" if re.search(r"fall", f.relative_to(src).as_posix().lower()) and not re.search(r"adl|daily", name) else "normal"
        records.append({
            "sample_id": "falldb." + re.sub(r"[^A-Za-z0-9]+", "_", f.relative_to(src).with_suffix("").as_posix()).strip("_"),
            "source": "falldb", "source_dataset": "FALL DATABASE (Zenodo 3886586)", "source_url": "https://zenodo.org/records/3886586",
            "source_label": f.relative_to(src).as_posix(), "visionai_label": kind,
            "media_path": f.relative_to(root).as_posix(), "media_type": "video", "checksum": sha256(f),
            "split_group": "falldb", "split": "test", "trainable": False,
            "license": "freely available for non-commercial research use (evaluation only here)",
        })
    return records


def ubsuitfall(root: Path, src: Path) -> list[dict]:
    import csv
    records = []
    for subject in ("S01", "S02"):
        for row in csv.DictReader((src / subject / "fall_labels.csv").open(encoding="utf-8")):
            if int(row["n_frames"]) == 0:  # released as missing/corrupted
                continue
            # Released name (MANIFEST.csv); original_filename is the camera's own name.
            f = src / subject / row["camera"] / f"Activity{int(row['activity_id'])}Trial{int(row['trial_id'])}.mp4"
            fall = row["category"] == "FALL"
            # Labels are 1-based frames of an ffmpeg fps=10 extraction: frame k is at (k - 1) / 10 s.
            records.append({
                "sample_id": f"ubsuitfall.{row['trial_uid']}.{row['camera']}", "source": "ubsuitfall",
                "source_dataset": "UB-SuitFall (Zenodo 23884437)", "source_url": "https://zenodo.org/records/23884437",
                "source_label": row["activity_name"], "visionai_label": "falling" if fall else "normal",
                "media_path": f.relative_to(root).as_posix(), "media_type": "video", "checksum": sha256(f),
                "split_group": "ubsuitfall", "split": "test", "trainable": False, "person_id": subject,
                "camera_view": {"CCTV-A": "frontal", "CCTV-B": "lateral"}[row["camera"]],
                "license": "CC BY-NC-SA 4.0 (evaluation only here)",
                "first_fall_s": round((int(row["fall_start_frame"]) - 1) / float(row["fps"]), 3) if fall else None,
                "impact_s": round((int(row["impact_frame"]) - 1) / float(row["fps"]), 3) if fall else None,
            })
    return records


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", choices=("shreeya", "urfall", "falldb", "ubsuitfall"))
    parser.add_argument("--root", type=Path, default=Path.cwd())
    args = parser.parse_args(argv)
    src = {"shreeya": "datasets/external/shreeya-fall", "urfall": "datasets/external/urfall",
           "falldb": "datasets/external/falldb/extracted", "ubsuitfall": "datasets/external/ubsuitfall"}[args.source]
    records = {"shreeya": shreeya, "urfall": urfall, "falldb": falldb, "ubsuitfall": ubsuitfall}[args.source](args.root, args.root / src)
    out = args.root / "behavior-dataset" / "manifests" / f"{args.source}.jsonl"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in records), encoding="utf-8")
    from collections import Counter
    print(json.dumps({"clips": len(records), "by_split_label": Counter(f"{r['split']}:{r['visionai_label']}" for r in records),
                      "groups": len({r["split_group"] for r in records})}, default=dict, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Extract per-class clips from a KTH Actions zip into the VisionAI
external dataset layout, preserving source labels.

KTH filename convention: person01_walking_d1_uncomp.avi (person id, action,
scenario d1-d4). We map KTH action -> VisionAI taxonomy but keep the KTH
label verbatim in source_label; nothing is inferred beyond the documented
KTH README convention (http://www.nada.kth.se/cvap/actions/00sikha04.pdf).
"""
from __future__ import annotations

import argparse
import json
import re
import zipfile
from pathlib import Path

# KTH action -> VisionAI taxonomy. KTH boxing is punching-motion but is a
# staged/acted dataset and per skill instructions must NOT be treated as
# real fighting; kept separate as auxiliary/hard-negative per taxonomy rule 12.
KTH_TO_VISIONAI = {
    "walking": "walking",
    "jogging": "running",       # jogging is closest available proxy for running
    "running": "running",
    "boxing": "punching",       # single-arm punching motion, staged -> hard-negative-eligible for fighting
    "handclapping": "hard-negatives",
    "handwaving": "hard-negatives",
}

FNAME_RE = re.compile(r"(person\d+)_([a-z]+)_(d\d)_uncomp\.avi", re.IGNORECASE)


def extract_zip(zip_path: Path, extract_root: Path) -> list[Path]:
    out_dir = extract_root / zip_path.stem
    out_dir.mkdir(parents=True, exist_ok=True)
    extracted = []
    try:
        with zipfile.ZipFile(zip_path) as zf:
            bad = zf.testzip()
            if bad is not None:
                raise zipfile.BadZipFile(f"corrupt member: {bad}")
            for member in zf.namelist():
                if member.endswith("/"):
                    continue
                zf.extract(member, out_dir)
                extracted.append(out_dir / member)
    except zipfile.BadZipFile as exc:
        return []
    return extracted


def build_metadata(video_path: Path, source_dataset: str, license_: str, source_url: str) -> dict | None:
    m = FNAME_RE.match(video_path.name)
    if not m:
        return None
    person_id, action, scenario = m.groups()
    action = action.lower()
    visionai_label = KTH_TO_VISIONAI.get(action, "unknown")
    return {
        "sample_id": video_path.stem,
        "source": "kth",
        "source_url": source_url,
        "source_dataset": source_dataset,
        "source_label": action,
        "visionai_label": visionai_label,
        "media_path": str(video_path),
        "media_type": "video",
        "person_id": person_id,
        "video_id": video_path.stem,
        "session_id": f"{person_id}_{scenario}",
        "camera_id": None,
        "scenario": scenario,
        "review_status": "unreviewed_public_dataset",
        "license": license_,
        "hard_negative": visionai_label == "hard-negatives",
        "notes": "KTH Actions is a staged/acted lab dataset; boxing/handclapping/handwaving are NOT treated as real fighting per taxonomy safety rule.",
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--zips-dir", required=True, type=Path)
    parser.add_argument("--extract-root", required=True, type=Path)
    parser.add_argument("--metadata-out", required=True, type=Path)
    parser.add_argument("--quarantine", type=Path, default=Path("datasets/quarantine"))
    args = parser.parse_args()

    args.extract_root.mkdir(parents=True, exist_ok=True)
    args.quarantine.mkdir(parents=True, exist_ok=True)

    zips = sorted(args.zips_dir.rglob("*.zip"))
    all_meta = []
    corrupt = 0
    unmapped = 0
    for zp in zips:
        videos = extract_zip(zp, args.extract_root)
        if not videos and zp.exists():
            corrupt += 1
            print(f"[corrupt] {zp}")
            continue
        for v in videos:
            if v.suffix.lower() != ".avi":
                continue
            meta = build_metadata(
                v, source_dataset="KTH Actions",
                license_="Free for research use, KTH Royal Institute of Technology",
                source_url="https://www.csc.kth.se/cvap/actions/",
            )
            if meta is None:
                unmapped += 1
                continue
            all_meta.append(meta)

    args.metadata_out.parent.mkdir(parents=True, exist_ok=True)
    with open(args.metadata_out, "w", encoding="utf-8") as f:
        for m in all_meta:
            f.write(json.dumps(m, ensure_ascii=False) + "\n")

    print(json.dumps({
        "zips_processed": len(zips),
        "corrupt_zips": corrupt,
        "videos_mapped": len(all_meta),
        "unmapped_filenames": unmapped,
    }))


if __name__ == "__main__":
    main()

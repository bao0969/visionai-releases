"""Le2i and HQFDS from Zenodo record 23956069 as clean test sets (evaluation only).

See reports/fall-upfall-protocol-20261126.md, amendment 1.

- Le2i: the record ships every original video as consecutive, temporally
  labelled segments (LE2I/LE2I/le2i.csv, OmniFall class ids). Each video is
  rebuilt by concatenating its segment files in time order (re-encoded once to
  H.264 at the same size and rate) into le2i-full/<room>_video_<n>.mp4. Fall
  start = start of the first `fall` (1) segment minus the start of the first
  segment.
- HQFDS: HQFDS_P/<Fall|ADL>..._Cam<k>_....avi, 10 s clips, labels from the name.

    python -m training.ingest_clean2      # writes behavior-dataset/manifests-sealed/{le2i,hqfds}.jsonl
"""
from __future__ import annotations

import csv
import hashlib
import json
import re
import subprocess
import tempfile
from collections import defaultdict
from pathlib import Path

SRC = Path("datasets/external/omnifall-zenodo")
OMNIFALL = {0: "walk", 1: "fall", 2: "fallen", 3: "sit_down", 4: "sitting", 5: "lie_down", 6: "lying", 7: "stand_up",
            8: "standing", 9: "other", 10: "kneel_down", 11: "kneeling", 12: "squat_down", 13: "squatting", 14: "crawl", 15: "jump"}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def le2i() -> list[dict]:
    base = SRC / "LE2I" / "LE2I"
    out_dir = SRC / "le2i-full"
    out_dir.mkdir(exist_ok=True)
    segments = defaultdict(list)
    for row in csv.DictReader((base / "le2i.csv").open(encoding="utf-8")):
        segments[row["path"]].append((float(row["start"]), float(row["end"]), int(row["label"])))
    records = []
    for path, segs in sorted(segments.items()):
        segs.sort()
        room, video = path.split("/")
        n = video.split("_")[1]
        files = []
        for start, end, label in segs:
            pattern = re.compile(rf"^\d+_video_{n}_{label}_{start:.3f}_{end:.3f}_.*\.avi$")
            hits = [f for f in (base / "clips" / room).iterdir() if pattern.match(f.name)]
            if len(hits) != 1:
                raise SystemExit(f"segment not found uniquely: {path} {start} {end} {label}: {hits}")
            files.append(hits[0])
        out = out_dir / f"{room}_{video}.mp4"
        if not out.exists():
            with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as listing:
                listing.writelines(f"file '{f.resolve()}'\n" for f in files)
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", listing.name,
                            "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-an", str(out)], check=True)
            Path(listing.name).unlink()
        t0 = segs[0][0]
        fall = [s for s in segs if s[2] == 1]
        classes = sorted({OMNIFALL[s[2]] for s in segs})
        records.append({
            "sample_id": f"le2i.{room}.{video}", "source": "le2i", "source_dataset": "Le2i via Zenodo 23956069 (OmniFall labels)",
            "source_url": "https://zenodo.org/records/23956069", "source_label": "+".join(classes),
            "visionai_label": "falling" if fall else "normal", "media_path": out.as_posix(), "media_type": "video",
            "checksum": sha256(out), "split_group": "le2i", "split": "test", "trainable": False, "camera_view": room,
            "first_fall_s": round(fall[0][0] - t0, 3) if fall else None,
            "segments": [{"label": OMNIFALL[l], "start_s": round(s - t0, 3), "end_s": round(e - t0, 3)} for s, e, l in segs],
            "license": "research terms of Le2i; record listed CC BY 4.0 (evaluation only here)",
        })
    return records


def hqfds() -> list[dict]:
    records = []
    for f in sorted((SRC / "HQFDS_P").glob("*.avi")):
        fall = f.name.startswith("Fall")
        cam = re.search(r"_Cam(\d+)_", f.name)
        records.append({
            "sample_id": f"hqfds.{f.stem}", "source": "hqfds", "source_dataset": "HQFDS via Zenodo 23956069",
            "source_url": "https://zenodo.org/records/23956069", "source_label": "fall" if fall else "ADL",
            "visionai_label": "falling" if fall else "normal", "media_path": f.as_posix(), "media_type": "video",
            "checksum": sha256(f), "split_group": "hqfds", "split": "test", "trainable": False,
            "camera_view": f"Cam{cam.group(1)}" if cam else None, "first_fall_s": None,
            "license": "HQFDS research terms; record listed CC BY 4.0 (evaluation only here)",
        })
    return records


def main() -> int:
    out = Path("behavior-dataset/manifests-sealed")
    out.mkdir(parents=True, exist_ok=True)
    for name, build in (("le2i", le2i), ("hqfds", hqfds)):
        rows = build()
        (out / f"{name}.jsonl").write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
        print(name, len(rows), "falls", sum(r["visionai_label"] == "falling" for r in rows))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

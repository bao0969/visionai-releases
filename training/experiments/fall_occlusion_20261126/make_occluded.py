"""Synthetic occlusion of licensed public clips: furniture hiding the lower body.

For every CAUCAFall (CC BY 4.0) and GMDCSA-24 (MIT / CC BY 4.0) clip of the
sealed manifests (train = development, val = held out; no test set is touched),
a full-width band of flat "furniture" colour covers the frame from
`bottom - f * height` down, where bottom/height come from the tallest detector
box of the person in the original clip (the person standing). f = 0.45 hides the
legs of a standing person; f = 0.60 also the hips. Someone sitting, kneeling,
lying or fallen behind the band is mostly or fully hidden, which is the failure
seen on the desktop (no skeleton, only part of the person). Nothing else changes.

    python training/experiments/fall_occlusion_20261126/make_occluded.py
writes datasets/prepared/occluded/<sample_id>.occ45.mp4 / .occ60.mp4 and
behavior-dataset/manifests-sealed/occluded.jsonl.
"""
from __future__ import annotations

import json
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

MAN = Path("behavior-dataset/manifests-sealed")
BOXES = Path("datasets/prepared/pose-actions/boxes-3hz")
OUT = Path("datasets/prepared/occluded")
LEVELS = {"occ45": 0.45, "occ60": 0.60}
COLOUR = "0x6E5040"  # brown, like a table or a bed frame


def tallest(sample_id: str):
    path = BOXES / f"{sample_id}.npz"
    if not path.exists():
        return None
    b = np.load(path)["boxes"].reshape(-1, 5)
    b = b[b[:, 4] >= 0]
    if not len(b):
        return None
    h = b[:, 3] - b[:, 1]
    i = int(np.argmax(h))
    return float(b[i, 3]), float(h[i])


def job(args):
    record, level, f = args
    out = OUT / f"{record['sample_id']}.{level}.mp4"
    ref = tallest(record["sample_id"])
    if ref is None:
        return None
    bottom, height = ref
    y = max(0, int(round(bottom - f * height)))
    if not out.exists():
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", record["media_path"], "-vf",
                        f"drawbox=x=0:y={y}:w=iw:h=ih-{y}:color={COLOUR}:t=fill",
                        "-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p", "-an", str(out)], check=True)
    return {**record, "sample_id": f"{record['sample_id']}.{level}", "media_path": out.as_posix(),
            "occlusion": {"level": level, "band_top_px": y, "fraction_of_standing_height": f},
            "notes": "synthetic occlusion (training/experiments/fall_occlusion_20261126/make_occluded.py)"}


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    jobs = []
    for name in ("caucafall", "gmdcsa24"):
        for line in (MAN / f"{name}.jsonl").read_text().splitlines():
            r = json.loads(line)
            if r["split"] in ("train", "val"):
                jobs += [(r, level, f) for level, f in LEVELS.items()]
    with ThreadPoolExecutor(4) as pool:
        rows = [r for r in pool.map(job, jobs) if r]
    (MAN / "occluded.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    print(json.dumps({"clips": len(rows), "falls": sum(r["visionai_label"] == "falling" for r in rows)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

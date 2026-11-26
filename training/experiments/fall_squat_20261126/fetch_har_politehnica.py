"""Fetch the deliberate-lowering clips of HAR Politehnica (Zenodo 23544633, CC BY 4.0).

NTU-style actions recorded by two cameras, 192 people. Only the members needed are
read from the 6.5 GB zip by HTTP range: A80 squat down, A101 cross toe touch
(bending), A8 sit down, A9 stand up, A42 staggering. Writes the videos under
datasets/external/har-politehnica/ and a manifest behavior-dataset/manifests-sealed/
har-politehnica.jsonl in which each person is assigned to "dev" or "test" by a
fixed hash of the person id (sha256, even = dev), so one person never appears in
both halves. No clip is chosen by its content.
"""
import hashlib
import importlib.util
import io
import json
import re
import shutil
import sys
import zipfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("fe", "training/experiments/fall_eviora_20261126/fetch_eviora.py")
fe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fe)

URL = "https://zenodo.org/records/23544633/files/HAR%20Politehnica%20Dataset.zip?download=1"
ACTIONS = {"A80": "squat down", "A101": "cross toe touch", "A8": "sit down", "A9": "stand up", "A42": "staggering"}
OUT = Path("datasets/external/har-politehnica")


def half(person):
    return "dev" if int(hashlib.sha256(person.encode()).hexdigest(), 16) % 2 == 0 else "test"


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    z = zipfile.ZipFile(io.BufferedReader(fe.Ranged(URL), 4 << 20))
    rows = []
    for info in z.infolist():
        m = re.fullmatch(r"Camera(\d+)_(\w+?)_([A-Z]\d+(?:-v\d)?)\.avi", info.filename.split("/")[-1])
        if not m or m.group(3) not in ACTIONS:
            continue
        cam, person, act = m.groups()
        dst = OUT / f"Camera{cam}_{person}_{act}.avi"
        if not dst.exists():
            tmp = dst.with_suffix(".part")
            with z.open(info) as src, open(tmp, "wb") as f:
                shutil.copyfileobj(src, f, 1 << 20)
            tmp.rename(dst)
        rows.append({"sample_id": f"harpoli.cam{cam}.{person}.{act}", "source": "har-politehnica",
                     "source_dataset": "HAR Politehnica (Zenodo 23544633)", "source_url": "https://zenodo.org/records/23544633",
                     "source_label": ACTIONS[act], "visionai_label": "normal", "media_path": str(dst), "media_type": "video",
                     "camera_id": f"camera{cam}", "person_id": f"harpoli-{person}", "split": half(person), "license": "CC BY 4.0"})
    rows.sort(key=lambda r: r["sample_id"])
    Path("behavior-dataset/manifests-sealed/har-politehnica.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    print(len(rows), "clips;", {s: sum(r["split"] == s for r in rows) for s in ("dev", "test")}, file=sys.stderr)


if __name__ == "__main__":
    main()

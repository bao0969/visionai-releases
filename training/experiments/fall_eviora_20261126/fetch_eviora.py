"""Fetch a fixed subset of EVIORA-HAR (Zenodo 22239523, CC BY-NC 4.0, evaluation
only) without downloading the 131 GB archive: the zip central directory is read
over HTTP range requests and only the chosen MP4 members are pulled.

Subset (decided before any of them was scored, deterministic):
  falls   - healthy-adult fall cohort, A06 forward / A07 sideward / A08 backward:
            per activity, the lowest-numbered included trial of each subject with
            both FV and OV video, first 15 subjects in id order -> 45 trials;
  ADL     - older-adult cohort, A01 walk / A02 stand-sit / A04 sit-lay (lying
            down on purpose): same rule -> 45 trials.
Each trial: FV (CAM 1, Untrimmed_Part04) and OV (CAM 2, Untrimmed_Part05).
For falls, the trimmed falling segment (Trimmed parts, FV/OV) is fetched too, to
locate the fall start inside the untrimmed video.

    python training/experiments/fall_eviora_20261126/fetch_eviora.py
"""
import csv
import io
import json
import sys
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path

ROOT = Path("datasets/external/eviora")
BASE = "https://zenodo.org/records/22239523/files/{}?download=1"


class Ranged(io.RawIOBase):
    def __init__(self, url):
        self.url, self.pos = url, 0
        self.size = int(urllib.request.urlopen(urllib.request.Request(url, method="HEAD")).headers["Content-Length"])

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = offset if whence == 0 else self.pos + offset if whence == 1 else self.size + offset
        return self.pos

    def readinto(self, buffer):
        n = len(buffer)
        if n == 0 or self.pos >= self.size:
            return 0
        req = urllib.request.Request(self.url, headers={"Range": f"bytes={self.pos}-{min(self.size, self.pos + n) - 1}"})
        data = urllib.request.urlopen(req, timeout=300).read()
        buffer[:len(data)] = data
        self.pos += len(data)
        return len(data)


def open_zip(name):
    return zipfile.ZipFile(io.BufferedReader(Ranged(BASE.format(name)), 4 << 20))


def choose(meta_untrimmed):
    rows = [r for r in csv.DictReader(open(meta_untrimmed, encoding="utf-8-sig")) if r["exclusion_status"] == "included"
            and r["FV"] == "True" and r["OV"] == "True"]
    picked = []
    for acts, prefix in ((("A06", "A07", "A08"), "SA"), (("A01", "A02", "A04"), "S")):
        for act in acts:
            by_subject = defaultdict(list)
            for r in rows:
                sid = r["subject_id"]
                if r["source_activity_id"] == act and sid.startswith(prefix) and (prefix == "SA" or not sid.startswith("SA")):
                    by_subject[sid].append(r)
            for sid in sorted(by_subject, key=lambda s: int(s.lstrip("SA")))[:15]:
                picked.append(min(by_subject[sid], key=lambda r: int(r["trial_number"])))
    return picked


def main():
    # From Machine-metadata.zip of the same record (fetched and unzipped there first).
    meta = ROOT / "8_Metadata-EVIORA-HAR_Untrimmed.csv"
    meta_t = ROOT / "8_Metadata-EVIORA-HAR_Trimmed.csv"
    if not meta.exists():
        ROOT.mkdir(parents=True, exist_ok=True)
        z = open_zip("Machine-metadata.zip")
        for name in ("8_Metadata-EVIORA-HAR_Untrimmed.csv", "8_Metadata-EVIORA-HAR_Trimmed.csv"):
            (ROOT / name).write_bytes(z.read(name))
    picked = choose(meta)
    trimmed = [r for r in csv.DictReader(open(meta_t, encoding="utf-8-sig")) if r["activity"].lower().startswith("fall")]
    want = defaultdict(list)  # zip part -> members
    rows = []
    for r in picked:
        key = (r["subject_id"], r["source_activity_id"], r["trial_number"])
        row = {"subject": r["subject_id"], "activity": r["activity"], "act": r["source_activity_id"], "trial": int(r["trial_number"]),
               "fv": r["FV_file_path"], "ov": r["OV_file_path"]}
        want["EVIORA_Untrimmed_Part04.zip"].append(r["FV_file_path"])
        want["EVIORA_Untrimmed_Part05.zip"].append(r["OV_file_path"])
        seg = [t for t in trimmed if (t["subject_id"], t["source_activity_id"], t["trial_number"]) == key]
        if seg:
            s = min(seg, key=lambda t: int(t["segment_number"]))
            row.update(fall_seg_fv=s["FV_file_path"], fall_seg_ov=s["OV_file_path"], fall_seg_duration=float(s["FV_duration_s"] or 0))
        rows.append(row)
    # Trimmed fall segments live in the Trimmed parts; find which part holds each.
    need = {p for r in rows for p in (r.get("fall_seg_fv"), r.get("fall_seg_ov")) if p}
    for part in ("EVIORA_Trimmed_Part04.zip", "EVIORA_Trimmed_Part05.zip", "EVIORA_Trimmed_Part06.zip"):
        names = set(open_zip(part).namelist())
        for p in list(need):
            if p in names:
                want[part].append(p)
                need.discard(p)
    print(json.dumps({"trials": len(rows), "missing_trimmed": len(need), **{k: len(v) for k, v in want.items()}}), flush=True)
    only = sys.argv[1:]  # optional: fetch only these zip parts (run several processes in parallel)
    for part, members in want.items():
        if only and part not in only:
            continue
        z = open_zip(part)
        for m in members:
            out = ROOT / m
            if out.exists() and out.stat().st_size == z.getinfo(m).file_size:
                continue
            out.parent.mkdir(parents=True, exist_ok=True)
            tmp = out.with_suffix(".part")
            with z.open(m) as src, open(tmp, "wb") as dst:
                while chunk := src.read(4 << 20):
                    dst.write(chunk)
            tmp.replace(out)
            print("got", m, flush=True)
    (ROOT / "subset.json").write_text(json.dumps(rows, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Stream UP-Fall camera recordings into small mp4s (evaluation only).

UP-Fall (https://sites.google.com/up.edu.mx/har-up/) publishes one Google
Drive zip of PNG/JPG frames per subject/activity/trial/camera, plus one sensor
CSV ("DataSet") per trial whose last column is the activity tag. The data
licence is not stated, so these files are used for evaluation only
(reports/fall-upfall-protocol-20261126.md).

For each recording: download the zip, check it is a zip (Drive answers with an
HTML "quota exceeded" page when it throttles), unpack it to a scratch folder,
read frame times from the file names, encode the frames unchanged into an mp4
whose frame durations follow those times, and delete the zip and frames.
`meta/<rec>.json` keeps the first frame time, frame count and rate.
`status.json` records every attempt, so later passes only retry what is
missing. Disk use stays at one recording at a time.

    python -m training.fetch_upfall links      # parse the site's HTML into links.json
    python -m training.fetch_upfall csv        # all DataSet CSVs (labels)
    python -m training.fetch_upfall video [--hours 6]
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import tempfile
import time
import zipfile
from datetime import datetime
from pathlib import Path

ROOT = Path("datasets/external/upfall")
SITE = "https://sites.google.com/up.edu.mx/har-up/"
DRIVE = "https://drive.usercontent.google.com/download?id={id}&export=download&confirm=t"
STAMP = re.compile(r"(\d{4}-\d{2}-\d{2})T(\d{2})[_:](\d{2})[_:](\d{2}(?:\.\d+)?)")


def curl(url: str, out: Path, timeout_s: int = 1800) -> bool:
    return subprocess.run(["curl", "-sSL", "-m", str(timeout_s), "-o", str(out), url], check=False).returncode == 0


def links() -> int:
    import html
    page = ROOT / "site.html"
    curl(SITE, page)
    text = html.unescape(html.unescape(page.read_text(encoding="utf-8", errors="replace")))
    current, out = None, {}
    for m in re.finditer(r'(Subject\d+Activity\d+Trial\d+)|uc\?id=([\w-]+)&export=download">([^<]+)<', text):
        if m.group(1):
            current = m.group(1)
        elif current and m.group(3) in ("Camera1", "Camera2", "DataSet"):
            out.setdefault(current, {})[m.group(3)] = m.group(2)
    (ROOT / "links.json").write_text(json.dumps(out, indent=0))
    print(json.dumps({"trials": len(out), "camera1": sum("Camera1" in v for v in out.values()),
                      "camera2": sum("Camera2" in v for v in out.values())}))
    return 0


def is_zip(path: Path) -> bool:
    with path.open("rb") as f:
        return f.read(2) == b"PK"


def stamp_s(name: str) -> float | None:
    m = STAMP.search(name)
    if not m:
        return None
    return datetime.fromisoformat(f"{m.group(1)}T{m.group(2)}:{m.group(3)}:{m.group(4)}").timestamp()


def csvs() -> int:
    table = json.loads((ROOT / "links.json").read_text())
    (ROOT / "dataset").mkdir(parents=True, exist_ok=True)
    ok = bad = 0
    for trial, ids in sorted(table.items()):
        out = ROOT / "dataset" / f"{trial}.csv"
        if out.exists() and out.read_bytes()[:10] == b"TimeStamps":
            ok += 1
            continue
        if "DataSet" in ids and curl(DRIVE.format(id=ids["DataSet"]), out, 300) and out.read_bytes()[:10] == b"TimeStamps":
            ok += 1
        else:
            out.unlink(missing_ok=True)
            bad += 1
    print(json.dumps({"csv_ok": ok, "csv_missing": bad}))
    return 0


def encode(frames: list[Path], out: Path) -> dict:
    times = [stamp_s(f.name) for f in frames]
    if any(t is None for t in times):
        times = [i / 18.0 for i in range(len(frames))]  # no stamps in names: nominal 18 fps
    order = sorted(range(len(frames)), key=lambda i: times[i])
    frames, times = [frames[i] for i in order], [times[i] for i in order]
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as listing:
        for i, f in enumerate(frames):
            listing.write(f"file '{f.resolve()}'\n")
            listing.write(f"duration {max(1e-3, (times[i + 1] - times[i]) if i + 1 < len(frames) else 1 / 18):.6f}\n")
        listing.write(f"file '{frames[-1].resolve()}'\n")
    span = times[-1] - times[0]
    fps = (len(frames) - 1) / span if span > 0 else 18.0
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", listing.name,
                    "-fps_mode", "vfr", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", str(out)], check=True)
    Path(listing.name).unlink()
    return {"frames": len(frames), "first_frame_unix": times[0], "duration_s": span, "fps": round(fps, 3),
            "stamped": all(stamp_s(f.name) is not None for f in frames)}


def videos(hours: float) -> int:
    table = json.loads((ROOT / "links.json").read_text())
    status_path = ROOT / "status.json"
    try:
        status = json.loads(status_path.read_text()) if status_path.exists() else {}
    except json.JSONDecodeError:
        status = {}  # a status file cut short by an older version: the videos on disk still count
    (ROOT / "video").mkdir(parents=True, exist_ok=True)
    (ROOT / "meta").mkdir(parents=True, exist_ok=True)
    deadline = time.time() + hours * 3600
    todo = [(trial, cam) for trial in sorted(table) for cam in ("Camera1", "Camera2") if cam in table[trial]]
    while time.time() < deadline:
        missing = [(t, c) for t, c in todo if not (ROOT / "video" / f"{t}{c}.mp4").exists()]
        if not missing:
            break
        throttled = 0
        for trial, cam in missing:
            if time.time() >= deadline:
                break
            rec = f"{trial}{cam}"
            work = Path(tempfile.mkdtemp(prefix="upfall-", dir="/tmp"))
            try:
                z = work / "r.zip"
                ok = curl(DRIVE.format(id=table[trial][cam]), z)
                if not ok or not z.exists() or not is_zip(z):
                    status[rec] = {"state": "throttled" if z.exists() and not is_zip(z) else "failed", "at": time.time()}
                    throttled += 1
                    continue
                with zipfile.ZipFile(z) as archive:
                    archive.extractall(work / "f")
                z.unlink()
                frames = sorted(p for p in (work / "f").rglob("*") if p.suffix.lower() in (".png", ".jpg", ".jpeg"))
                if len(frames) < 2:
                    status[rec] = {"state": "empty", "at": time.time()}
                    continue
                meta = encode(frames, ROOT / "video" / f"{rec}.mp4")
                (ROOT / "meta" / f"{rec}.json").write_text(json.dumps(meta))
                status[rec] = {"state": "ok", "at": time.time(), **meta}
            except (zipfile.BadZipFile, subprocess.CalledProcessError, OSError) as error:
                status[rec] = {"state": "error", "error": str(error)[:200], "at": time.time()}
                (ROOT / "video" / f"{rec}.mp4").unlink(missing_ok=True)
            finally:
                shutil.rmtree(work, ignore_errors=True)
                # Atomic: a killed worker must not leave a half-written status file.
                tmp = status_path.with_suffix(".tmp")
                tmp.write_text(json.dumps(status, indent=0))
                tmp.replace(status_path)
        done = sum((ROOT / "video" / f"{t}{c}.mp4").exists() for t, c in todo)
        print(json.dumps({"pass_done": done, "of": len(todo), "throttled_this_pass": throttled}), flush=True)
        if throttled:
            time.sleep(1800)  # Drive quotas lift over hours; wait before the next pass
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("links", "csv", "video"))
    parser.add_argument("--hours", type=float, default=6.0)
    args = parser.parse_args(argv)
    ROOT.mkdir(parents=True, exist_ok=True)
    return {"links": links, "csv": csvs, "video": lambda: videos(args.hours)}[args.command]()


if __name__ == "__main__":
    raise SystemExit(main())

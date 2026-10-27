"""Cut MEVA activity instances into actor-centred clips under behavior-dataset/.

Reads the clips chosen in datasets/external/meva/meva_selection.json, their
Kitware KPF annotations (*.activities.yml for the instance and its actors,
*.geom.yml for the actors' boxes) and writes one H.264 clip per instance:
the activity span plus one second either side, cropped to the union of the
actors' boxes so a scene full of passers-by becomes a one- or two-person clip.

Only instances with src_status 'good' are used. Several MEVA cameras film the
same moment, so the split is decided per date/time window: clips on the same
date that start in the same hour or overlap in time form one group, and a
group goes wholly to train, val or test. MEVA publishes no actor identities,
and the same actors return on other days, so this split removes cross-camera
leakage but cannot promise unseen people.

Usage:
    python training/ingest_meva.py --meva datasets/external/meva --out behavior-dataset
"""
from __future__ import annotations

import argparse
import ast
import hashlib
import json
import re
import subprocess
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from training.public_action_splits import assign_group_splits, split_summary

ACTIVITY_TO_VISIONAI = {
    "person_sits_down": "sitting_down",
    "person_stands_up": "standing_up",
    "person_texts_on_phone": "using_phone",
    "person_talks_on_phone": "calling_phone",
    "person_picks_up_object": "bending",
    # Two people holding each other is the closest staged look-alike of a fight.
    "person_embraces_person": "hard-negatives",
}
CLIP_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})\.(\d{2})-(\d{2})-(\d{2})\.(\d{2})-(\d{2})-(\d{2})\.([a-z]+)\.(G\d+)$")
GEOM_RE = re.compile(r"'g0': '(\d+) (\d+) (\d+) (\d+)'.*'id1': (\d+).*'ts0': (\d+)")
PAD_SECONDS = 1.0
MAX_SECONDS = 10.0
MIN_CROP = 96
SEED = "visionai-meva-v1"


def parse_clip(name: str) -> dict:
    m = CLIP_RE.match(name)
    if not m:
        raise ValueError(f"unexpected MEVA clip name: {name}")
    date, h0, m0, s0, h1, m1, s1, site, camera = m.groups()
    start = int(h0) * 3600 + int(m0) * 60 + int(s0)
    end = int(h1) * 3600 + int(m1) * 60 + int(s1)
    return {"date": date, "hour": int(h0), "start_s": start, "end_s": end if end > start else end + 86400,
            "site": site, "camera": camera}


def time_window_groups(clips: list[str]) -> dict[str, str]:
    """Union clips on one date that start in the same hour or overlap in time."""
    parent = {c: c for c in clips}

    def find(c):
        while parent[c] != c:
            parent[c] = parent[parent[c]]
            c = parent[c]
        return c

    info = {c: parse_clip(c) for c in clips}
    for i, a in enumerate(clips):
        for b in clips[i + 1:]:
            x, y = info[a], info[b]
            if x["date"] != y["date"]:
                continue
            if x["hour"] == y["hour"] or (x["start_s"] < y["end_s"] and y["start_s"] < x["end_s"]):
                parent[find(a)] = find(b)
    members: dict[str, list[str]] = {}
    for c in clips:
        members.setdefault(find(c), []).append(c)
    names = {}
    for group in members.values():
        first = min(group, key=lambda c: info[c]["start_s"])
        last = max(group, key=lambda c: info[c]["end_s"])
        label = f"{info[first]['date']}.{first.split('.')[1]}..{last.split('.')[2]}"
        for c in group:
            names[c] = label
    return names


def read_activities(path: Path) -> list[dict]:
    result = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if "'act'" not in line:
            continue
        act = ast.literal_eval(line.lstrip("- ").strip())["act"]
        (name, _), = act["act2"].items()
        if name not in ACTIVITY_TO_VISIONAI:
            continue
        start, end = act["timespan"][0]["tsr0"]
        result.append({"activity": name, "id": act["id2"], "status": act.get("src_status", ""),
                       "actors": sorted(a["id1"] for a in act.get("actors", [])),
                       "start": int(start), "end": int(end)})
    return result


def read_boxes(path: Path, actor_ids: set[int]) -> dict[int, dict[int, tuple[int, int, int, int]]]:
    boxes: dict[int, dict[int, tuple[int, int, int, int]]] = {a: {} for a in actor_ids}
    with path.open(encoding="utf-8") as f:
        for line in f:
            m = GEOM_RE.search(line)
            if m and int(m.group(5)) in boxes:
                x1, y1, x2, y2, actor, frame = map(int, m.groups())
                boxes[actor][frame] = (x1, y1, x2, y2)
    return boxes


def clip_window(start: int, end: int, fps: float, frame_count: int) -> tuple[int, int]:
    pad = round(PAD_SECONDS * fps)
    longest = round(MAX_SECONDS * fps) - 2 * pad
    if end - start + 1 > longest:
        middle = (start + end) // 2
        start, end = middle - longest // 2, middle - longest // 2 + longest - 1
    return max(0, start - pad), min(frame_count - 1, end + pad)


def crop_box(boxes: list[tuple[int, int, int, int]], width: int, height: int) -> tuple[int, int, int, int]:
    """Padded union of the actor boxes, even-sized for H.264, inside the frame."""
    x1 = min(b[0] for b in boxes)
    y1 = min(b[1] for b in boxes)
    x2 = max(b[2] for b in boxes)
    y2 = max(b[3] for b in boxes)
    pad = round(0.2 * max(x2 - x1, y2 - y1))
    side_w = min(width, max(MIN_CROP, x2 - x1 + 2 * pad))
    side_h = min(height, max(MIN_CROP, y2 - y1 + 2 * pad))
    side_w -= side_w % 2
    side_h -= side_h % 2
    cx, cy = (x1 + x2) // 2, (y1 + y2) // 2
    x = min(max(0, cx - side_w // 2), width - side_w)
    y = min(max(0, cy - side_h // 2), height - side_h)
    return x - x % 2, y - y % 2, side_w, side_h


def probe(video: Path) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_packets",
                          "-show_entries", "stream=width,height,r_frame_rate,nb_read_packets",
                          "-of", "json", str(video)], capture_output=True, text=True, check=True).stdout
    stream = json.loads(out)["streams"][0]
    num, den = stream["r_frame_rate"].split("/")
    return {"width": int(stream["width"]), "height": int(stream["height"]), "fps": int(num) / int(den),
            "frame_count": int(stream["nb_read_packets"])}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def cut(job: dict) -> dict:
    out = Path(job["out"])
    if not out.exists():
        tmp = out.with_name(out.stem + ".part.mp4")
        x, y, w, h = job["crop"]
        subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-ss", f"{job['first'] / job['fps']:.4f}",
                        "-i", job["video"], "-frames:v", str(job["last"] - job["first"] + 1),
                        "-vf", f"crop={w}:{h}:{x}:{y}", "-an", "-c:v", "libx264", "-preset", "veryfast",
                        "-crf", "20", "-pix_fmt", "yuv420p", "-threads", "2", str(tmp)], check=True)
        tmp.replace(out)
    return {"checksum": sha256(out), "file_size_bytes": out.stat().st_size}


def plan(meva: Path, out_root: Path) -> tuple[list[dict], Counter]:
    selection = json.loads((meva / "meva_selection.json").read_text(encoding="utf-8"))["clips"]
    groups = time_window_groups(sorted(selection))
    jobs, skipped, seen = [], Counter(), set()
    for clip, entry in sorted(selection.items()):
        activities_path = meva / "annotations-repo" / entry["annotation"]
        video = meva / "videos" / Path(entry["video"]["key"]).name
        info, stream = parse_clip(clip), probe(video)
        instances = read_activities(activities_path)
        boxes = read_boxes(Path(str(activities_path).replace(".activities.yml", ".geom.yml")),
                           {a for inst in instances for a in inst["actors"]})
        for inst in instances:
            if inst["status"] != "good":
                skipped[f"src_status_{inst['status'] or 'missing'}"] += 1
                continue
            key = (clip, inst["activity"], tuple(inst["actors"]), inst["start"], inst["end"])
            if key in seen:
                skipped["duplicate_instance"] += 1
                continue
            seen.add(key)
            first, last = clip_window(inst["start"], inst["end"], stream["fps"], stream["frame_count"])
            in_window = [b for a in inst["actors"] for f, b in boxes[a].items() if first <= f <= last]
            if not in_window:
                skipped["no_actor_boxes"] += 1
                continue
            label = ACTIVITY_TO_VISIONAI[inst["activity"]]
            sample_id = f"meva.{clip}.a{inst['id']}"
            crop = crop_box(in_window, stream["width"], stream["height"])
            jobs.append({
                "sample_id": sample_id,
                "source": "meva",
                "source_dataset": "MEVA (Multiview Extended Video with Activities)",
                "source_url": "https://mevadata.org/",
                "source_label": inst["activity"],
                "visionai_label": label,
                "hard_negative": label == "hard-negatives",
                "media_path": f"{out_root.name}/{label}/{sample_id}.mp4",
                "media_type": "video",
                "source_video": f"datasets/external/meva/videos/{video.name}",
                "source_annotation": f"datasets/external/meva/annotations-repo/{entry['annotation']}",
                "session_id": clip,
                "camera_id": f"meva-{info['site']}-{info['camera']}",
                "track_id": "+".join(str(a) for a in inst["actors"]),
                "activity_frames": [inst["start"], inst["end"]],
                "clip_frames": [first, last],
                "start_ms": round(first / stream["fps"] * 1000),
                "end_ms": round((last + 1) / stream["fps"] * 1000),
                "fps": stream["fps"],
                "crop_xywh_source": list(crop),
                "source_resolution": [stream["width"], stream["height"]],
                "split_group": groups[clip],
                "license": "CC BY 4.0 (MEVA, Kitware); attribution required",
                "review_status": "unreviewed_public_dataset",
                "notes": "Staged multi-camera facility footage; not the deployment camera.",
                "out": str(out_root / label / f"{sample_id}.mp4"),
                "video": str(video),
                "first": first,
                "last": last,
                "crop": crop,
            })
    return jobs, skipped


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--meva", type=Path, default=Path("datasets/external/meva"))
    parser.add_argument("--out", type=Path, default=Path("behavior-dataset"))
    parser.add_argument("--workers", type=int, default=5)
    parser.add_argument("--plan-only", action="store_true")
    args = parser.parse_args(argv)

    jobs, skipped = plan(args.meva, args.out)
    group_counts: dict[str, Counter] = {}
    for job in jobs:
        group_counts.setdefault(job["split_group"], Counter())[job["visionai_label"]] += 1
    assignment = assign_group_splits(group_counts, SEED)
    for job in jobs:
        job["split"] = assignment[job["split_group"]]
    if not args.plan_only:
        for label in {job["visionai_label"] for job in jobs}:
            (args.out / label).mkdir(parents=True, exist_ok=True)
        with ThreadPoolExecutor(args.workers) as pool:
            for job, result in zip(jobs, pool.map(cut, jobs), strict=True):
                job.update(result)
    records = [{k: v for k, v in job.items() if k not in ("out", "video", "first", "last", "crop")} for job in jobs]
    summary = split_summary(records)
    summary.update({"source": "meva", "seed": SEED, "samples": len(records), "skipped": dict(skipped)})
    manifests = args.out / "manifests"
    manifests.mkdir(parents=True, exist_ok=True)
    if not args.plan_only:
        with (manifests / "meva.jsonl").open("w", encoding="utf-8") as f:
            for record in records:
                f.write(json.dumps(record, ensure_ascii=False) + "\n")
        (manifests / "meva.summary.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")
    print(json.dumps({k: summary[k] for k in ("samples", "skipped", "per_split_label", "leakage_check")}, indent=1))
    return 0 if summary["leakage_check"] == "PASSED" else 2


if __name__ == "__main__":
    raise SystemExit(main())

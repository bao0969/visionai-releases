"""Register SPHAR clips under behavior-dataset/, keeping each source's licence gate.

SPHAR (github.com/AlexanderMelde/SPHAR-Dataset) aggregates clips from many
datasets and leaves each clip under its original licence; the filename prefix
names the source. Only three prefixes may train a model here, the same ones
`real_cctv_sources.json` allows for `sphar-permissive`:

- ``utint_``: UT-Interaction (MIT per the SPHAR source table). Punch, kick and
  push are the aggressive interactions; handshake, hug and point are the
  look-alike hard negatives filmed in the same sequences.
- ``virat_``: VIRAT Ground (research and commercial). Walking, running, car and
  vehicle interactions and gesturing are the normal outdoor activity.
- ``meva_``: MEVA (CC BY 4.0), sit-down clips.

``bitint_`` (BIT-Interaction, non-commercial) and ``casia_`` (CASIA action,
research) are registered with ``split: benchmark``: they may measure a model
trained on the others, never train it. Every other prefix is ignored.

Split groups are the independent recordings: a UT-Interaction sequence (one
pair of actors on one set), a VIRAT scene, a MEVA date. A group lands in one
split only.

Usage:
    python training/ingest_sphar.py --sphar datasets/external/sphar --out behavior-dataset
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
from collections import Counter
from pathlib import Path

from training.public_action_splits import assign_group_splits, split_summary

SEED = "visionai-sphar-v1"
SOURCES = {
    "utint": {"dataset": "UT-Interaction (via SPHAR)", "license": "MIT per the SPHAR source table", "trainable": True},
    "virat": {"dataset": "VIRAT Ground (via SPHAR)", "license": "VIRAT: research and commercial use", "trainable": True},
    "meva": {"dataset": "MEVA (via SPHAR)", "license": "CC BY 4.0 (MEVA, Kitware); attribution required", "trainable": True},
    "bitint": {"dataset": "BIT-Interaction (via SPHAR)", "license": "non-commercial; benchmark only", "trainable": False},
    "casia": {"dataset": "CASIA action (via SPHAR)", "license": "research only; benchmark only", "trainable": False},
}
# (source prefix, source action) -> VisionAI behavior-dataset folder.
LABELS = {
    ("utint", "punch"): "punching",
    ("utint", "kick"): "fighting",
    ("utint", "push"): "fighting",
    ("utint", "handshake"): "hard-negatives",
    ("utint", "hug"): "hard-negatives",
    ("utint", "point"): "hard-negatives",
    ("bitint", "box"): "punching",
    ("bitint", "kick"): "fighting",
    ("bitint", "push"): "fighting",
    ("bitint", "handshake"): "hard-negatives",
    ("bitint", "hifive"): "hard-negatives",
    ("bitint", "hug"): "hard-negatives",
    ("bitint", "pat"): "hard-negatives",
    ("bitint", "bend"): "bending",
    ("virat", "carrying"): "walking",
    ("virat", "entering_facility"): "walking",
    ("virat", "exiting_facility"): "walking",
    ("virat", "running"): "running",
    ("virat", "entering_vehicle"): "normal",
    ("virat", "exiting_vehicle"): "normal",
    ("virat", "open_car"): "normal",
    ("virat", "close_car"): "normal",
    ("virat", "load_car"): "normal",
    ("virat", "unload_car"): "normal",
    # Raising an arm is the classic false punch.
    ("virat", "gesturing"): "hard-negatives",
    ("meva", "sitting"): "sitting_down",
    ("casia", "faint"): "falling",
    ("casia", "walk"): "walking",
    ("casia", "run"): "running",
    ("casia", "crouch"): "bending",
    ("casia", "wonder"): "walking",
    ("casia", "followalways"): "walking",
    ("casia", "followtogether"): "walking",
    ("casia", "meetapart"): "walking",
    ("casia", "meettogether"): "walking",
    ("casia", "overtake"): "walking",
    ("casia", "bend"): "bending",
    ("casia", "jump"): "hard-negatives",
    ("casia", "car"): "normal",
    ("casia", "fight"): "fighting",
}
UTINT_RE = re.compile(r"^utint_(\d+)_(\d+)_([a-z]+)\.mp4$")
BITINT_RE = re.compile(r"^bitint_([a-z]+)_(\d+)\.mp4$")
VIRAT_RE = re.compile(r"^virat_VIRAT_S_(\d{4})(\d{2})(?:_\d+_\d+_\d+)?_([a-z_]+?)_\d+\.mp4$")
MEVA_RE = re.compile(r"^meva_(\d{4}-\d{2}-\d{2})\..*?\.(G\d+)_.*\.mp4$")
CASIA_RE = re.compile(r"^casia_([a-z]+)_p(\d+(?:p\d+)?)_([a-z]+)_a\d+\.mp4$")


def parse_name(name: str, folder: str) -> dict | None:
    """Source prefix, source action and independence group of one SPHAR file."""
    if m := UTINT_RE.match(name):
        return {"prefix": "utint", "action": m.group(3), "group": f"utint-seq{int(m.group(2)):02d}"}
    if m := BITINT_RE.match(name):
        return {"prefix": "bitint", "action": m.group(1), "group": "bitint"}
    if m := VIRAT_RE.match(name):
        return {"prefix": "virat", "action": m.group(3), "group": f"virat-scene{m.group(1)}"}
    if m := MEVA_RE.match(name):
        # SPHAR folds MEVA sit-downs into its `sitting` folder.
        action = "sitting" if folder == "sitting" else None
        return {"prefix": "meva", "action": action, "group": f"meva-{m.group(1)}"}
    if m := CASIA_RE.match(name):
        return {"prefix": "casia", "action": m.group(3), "group": f"casia-p{m.group(2)}"}
    return None


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def place(source: Path, target: Path) -> None:
    """Hard-link when possible: the clip is unchanged and needs no second copy."""
    if target.exists():
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.link(source, target)
    except OSError:
        shutil.copy2(source, target)


def plan(sphar: Path, out_root: Path, max_per_label_group: int) -> tuple[list[dict], Counter]:
    records, skipped = [], Counter()
    taken: Counter = Counter()
    for path in sorted((sphar / "videos").glob("*/*.mp4")):
        parsed = parse_name(path.name, path.parent.name)
        if parsed is None:
            skipped["prefix_not_allowed"] += 1
            continue
        label = LABELS.get((parsed["prefix"], parsed["action"]))
        if label is None:
            skipped[f"unmapped_{parsed['prefix']}_{parsed['action']}"] += 1
            continue
        source = SOURCES[parsed["prefix"]]
        # VIRAT has 1,111 walking clips; a cap per scene keeps one class and
        # one scene from dominating the fit. Benchmarks are measured whole.
        key = (label, parsed["group"])
        if source["trainable"] and max_per_label_group and taken[key] >= max_per_label_group:
            skipped[f"capped_{label}"] += 1
            continue
        taken[key] += 1
        sample_id = f"sphar.{path.stem}"
        records.append({
            "sample_id": sample_id,
            "source": f"sphar-{parsed['prefix']}",
            "source_dataset": source["dataset"],
            "source_url": "https://github.com/AlexanderMelde/SPHAR-Dataset",
            "source_label": parsed["action"],
            "sphar_class": path.parent.name,
            "visionai_label": label,
            "hard_negative": label == "hard-negatives",
            "media_path": f"{out_root.name}/{label}/{sample_id}.mp4",
            "media_type": "video",
            "source_video": str(path.relative_to(sphar)),
            "session_id": parsed["group"],
            "camera_id": parsed["group"],
            "split_group": parsed["group"],
            "trainable": source["trainable"],
            "license": source["license"],
            "review_status": "unreviewed_public_dataset",
            "notes": "Public staged/outdoor footage; not the deployment camera.",
            "_source_path": str(path),
        })
    return records, skipped


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sphar", type=Path, default=Path("datasets/external/sphar"))
    parser.add_argument("--out", type=Path, default=Path("behavior-dataset"))
    parser.add_argument("--max-per-label-group", type=int, default=40)
    parser.add_argument("--plan-only", action="store_true")
    args = parser.parse_args(argv)

    records, skipped = plan(args.sphar, args.out, args.max_per_label_group)
    trainable = [r for r in records if r["trainable"]]
    group_counts: dict[str, Counter] = {}
    for record in trainable:
        group_counts.setdefault(record["split_group"], Counter())[record["visionai_label"]] += 1
    assignment = assign_group_splits(group_counts, SEED)
    for record in records:
        record["split"] = assignment[record["split_group"]] if record["trainable"] else "benchmark"
    if not args.plan_only:
        for record in records:
            target = args.out / record["visionai_label"] / f"{record['sample_id']}.mp4"
            place(Path(record["_source_path"]), target)
            record["checksum"] = sha256(target)
            record["file_size_bytes"] = target.stat().st_size
    for record in records:
        del record["_source_path"]
    summary = split_summary(trainable)
    benchmark: dict[str, int] = {}
    for record in records:
        if not record["trainable"]:
            benchmark[record["visionai_label"]] = benchmark.get(record["visionai_label"], 0) + 1
    summary.update({"source": "sphar", "seed": SEED, "samples": len(records), "trainable_samples": len(trainable),
                    "benchmark_only_per_label": benchmark, "skipped": dict(skipped)})
    if not args.plan_only:
        manifests = args.out / "manifests"
        manifests.mkdir(parents=True, exist_ok=True)
        with (manifests / "sphar.jsonl").open("w", encoding="utf-8") as f:
            for record in records:
                f.write(json.dumps(record, ensure_ascii=False) + "\n")
        (manifests / "sphar.summary.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")
    print(json.dumps({k: summary[k] for k in ("samples", "trainable_samples", "per_split_label",
                                              "benchmark_only_per_label", "leakage_check")}, indent=1))
    return 0 if summary["leakage_check"] == "PASSED" else 2


if __name__ == "__main__":
    raise SystemExit(main())

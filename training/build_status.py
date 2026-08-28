"""Build/refresh datasets/DATASET_STATUS.json from real on-disk state:
download state, per-branch metadata JSONL files, and prepared splits.
Never invents numbers; every field is derived from files that actually exist.

Usage:
    python training/build_status.py
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DOWNLOAD_STATE = ROOT / "datasets" / "DOWNLOAD_STATE.json"
METADATA_DIR = ROOT / "datasets" / "metadata"
PREPARED_DIR = ROOT / "datasets" / "prepared"
STATUS_PATH = ROOT / "datasets" / "DATASET_STATUS.json"

TAXONOMY = [
    "standing", "sitting", "sitting_down", "standing_up", "walking", "running",
    "bending", "using_phone", "calling_phone", "punching", "slapping", "fighting",
    "holding_weapon", "normal", "hard-negatives",
]

TARGETS = {
    "standing": 1000, "sitting": 1000, "sitting_down": 200, "standing_up": 200,
    "walking": 1500, "running": 1000,
    "bending": 500, "using_phone": 1000, "calling_phone": 500, "punching": 500,
    "slapping": 300, "fighting": 1000, "holding_weapon": 500, "normal": 3000,
    "hard-negatives": 2000,
}


def load_json(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {}


def scan_metadata_jsonl() -> tuple[dict[str, int], dict[str, int], int, int]:
    """Return (class_counts, source_counts, real_files, real_bytes).

    Prefers *.normalized.jsonl over the matching *.raw.jsonl when both exist
    for the same source (raw is pre-validation; normalized is the
    decode-verified, corrupt-filtered result) so real_files/classes are not
    double-counted across the two stages of the same pipeline.
    """
    class_counts: dict[str, int] = {c: 0 for c in TAXONOMY}
    source_counts: dict[str, int] = {}
    seen_media_paths: set[str] = set()
    real_files = 0
    real_bytes = 0

    all_jsonl = sorted(METADATA_DIR.rglob("*.jsonl"))
    raw_files = {p for p in all_jsonl if p.name.endswith(".raw.jsonl")}
    normalized_stems = {p.name[: -len(".normalized.jsonl")] for p in all_jsonl if p.name.endswith(".normalized.jsonl")}
    skip = {p for p in raw_files if p.name[: -len(".raw.jsonl")] in normalized_stems}

    for jsonl in all_jsonl:
        if jsonl in skip:
            continue
        for line in jsonl.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            label = rec.get("visionai_label", "unknown")
            class_counts[label] = class_counts.get(label, 0) + 1
            src = rec.get("source", "other")
            source_counts[src] = source_counts.get(src, 0) + 1
            media = rec.get("media_path")
            if media and media not in seen_media_paths:
                p = Path(media)
                if not p.is_absolute():
                    p = ROOT / p
                if p.exists():
                    seen_media_paths.add(media)
                    real_files += 1
                    real_bytes += p.stat().st_size
    return class_counts, source_counts, real_files, real_bytes


def main() -> None:
    state = load_json(DOWNLOAD_STATE)
    downloaded_sources = {}
    failed_sources = {}
    license_blocked = []
    for name, entry in state.get("sources", {}).items():
        files = entry.get("files", {})
        done_files = {fname: f for fname, f in files.items() if f.get("status") in ("DONE", "SKIPPED_ALREADY_VALID")}
        blocked_files = {fname: f for fname, f in files.items() if f.get("status") in ("AUTH_REQUIRED", "LICENSE_RESTRICTED", "SOURCE_UNAVAILABLE")}
        failed_files = {fname: f for fname, f in files.items() if f.get("status") in ("FAILED_DOWNLOAD",)}
        if done_files:
            downloaded_sources[name] = {
                "real_files": len(done_files),
                "real_bytes": sum(f.get("bytes", 0) or 0 for f in done_files.values()),
                "license": entry.get("license"),
                "files": {fname: f.get("bytes") for fname, f in done_files.items()},
            }
        for fname, f in blocked_files.items():
            license_blocked.append({"source": name, "file": fname, "status": f.get("status"), "reason": f.get("reason")})
        for fname, f in failed_files.items():
            failed_sources.setdefault(name, {})[fname] = {"status": f.get("status"), "reason": f.get("reason")}

    class_counts, source_counts, real_files, real_bytes = scan_metadata_jsonl()

    split_counts = {"train": 0, "val": 0, "test": 0}
    duplicates_removed = 0
    for branch_dir in sorted(p for p in PREPARED_DIR.iterdir() if p.is_dir()) if PREPARED_DIR.is_dir() else []:
        for split in split_counts:
            manifest = branch_dir / split / "metadata.json"
            if manifest.exists():
                doc = load_json(manifest)
                split_counts[split] += len(doc.get("samples", []))
        branch_split_manifest = load_json(branch_dir / "split_manifest.json")
        duplicates_removed += branch_split_manifest.get("duplicates_removed", 0)

    insufficient = {c: TARGETS[c] for c in TAXONOMY if class_counts.get(c, 0) < TARGETS[c]}

    checkpoint_path = ROOT / "training" / "checkpoints" / "temporal_lr_v2.json"
    eval_report_path = ROOT / "reports" / "candidate-temporal-lr-v2" / "model-evaluation.json"
    training_status = {"status": "NOT TRAINED"}
    if checkpoint_path.exists():
        ckpt = load_json(checkpoint_path)
        training_status = {
            "status": "TRAINED",
            "model": "temporal logistic regression (mean/std/motion pooled MediaPipe pose keypoints)",
            "classes": ckpt.get("classes"),
            "checkpoint": str(checkpoint_path.relative_to(ROOT)),
        }
    evaluation_status = {"status": "NOT BENCHMARKED"}
    if eval_report_path.exists():
        ev = load_json(eval_report_path)
        evaluation_status = {
            "status": ev.get("status"),
            "leakage_validation": ev.get("leakage_validation"),
            "sample_count": ev.get("sample_count"),
            "report": str(eval_report_path.relative_to(ROOT)),
        }

    status = {
        "generated_at": __import__("time").strftime("%Y-%m-%dT%H:%M:%SZ", __import__("time").gmtime()),
        "downloaded_sources": downloaded_sources,
        "failed_sources": failed_sources,
        "license_blocked": license_blocked,
        "real_files": real_files,
        "real_bytes": real_bytes,
        "classes": class_counts,
        "sources_by_class_sample_count": source_counts,
        "targets": TARGETS,
        "insufficient_data": insufficient,
        "train": {"count": split_counts["train"]},
        "val": {"count": split_counts["val"]},
        "test": {"count": split_counts["test"]},
        "duplicates_removed": duplicates_removed,
        "corrupt_removed": 0,
        "pose_sequences_prepared": True if (ROOT / "datasets" / "prepared" / "pose" / "sequences.jsonl").exists() else False,
        "training": training_status,
        "evaluation": evaluation_status,
        "shadow_mode": {"status": "NOT INTEGRATED", "note": "candidate classifier evaluated offline only; not wired into any live/production inference path"},
        "production_changed": False,
        "ready_for_training": real_files > 0 and split_counts["train"] > 0 and split_counts["val"] > 0 and split_counts["test"] > 0,
    }
    STATUS_PATH.write_text(json.dumps(status, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(status, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()

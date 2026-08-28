"""Deduplicate media files via SHA-256 (exact) and perceptual hash (near
duplicate, images/video-frame level). Produces a dedup report and moves
duplicates into datasets/quarantine/duplicates/ (never silently deletes).

Usage:
    python training/dedup.py --root datasets/external --report datasets/metadata/dedup_report.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

try:
    from PIL import Image
    import imagehash  # optional; may not be installed
    HAVE_PHASH = True
except Exception:
    HAVE_PHASH = False

VIDEO_EXTS = {".avi", ".mp4", ".mov", ".mkv"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".bmp"}


def sha256_of(path: Path, chunk: int = 1 << 20) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(chunk), b""):
            h.update(block)
    return h.hexdigest()


def phash_of(path: Path) -> str | None:
    if not HAVE_PHASH:
        return None
    try:
        with Image.open(path) as img:
            return str(imagehash.average_hash(img))
    except Exception:
        return None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--quarantine", type=Path, default=Path("datasets/quarantine/duplicates"))
    parser.add_argument("--apply", action="store_true", help="actually move duplicates; default is dry-run report only")
    args = parser.parse_args()

    files = [p for p in args.root.rglob("*") if p.is_file() and p.suffix.lower() in (VIDEO_EXTS | IMAGE_EXTS)]
    by_sha: dict[str, list[Path]] = {}
    by_phash: dict[str, list[Path]] = {}

    for f in files:
        try:
            digest = sha256_of(f)
        except OSError as exc:
            continue
        by_sha.setdefault(digest, []).append(f)
        if f.suffix.lower() in IMAGE_EXTS:
            ph = phash_of(f)
            if ph:
                by_phash.setdefault(ph, []).append(f)

    exact_dupes = {k: [str(p) for p in v] for k, v in by_sha.items() if len(v) > 1}
    near_dupes = {k: [str(p) for p in v] for k, v in by_phash.items() if len(v) > 1}

    moved = 0
    if args.apply:
        args.quarantine.mkdir(parents=True, exist_ok=True)
        for digest, paths in exact_dupes.items():
            for p in paths[1:]:
                src = Path(p)
                dst = args.quarantine / f"{digest[:12]}_{src.name}"
                try:
                    src.replace(dst)
                    moved += 1
                except OSError:
                    pass

    report = {
        "total_files_scanned": len(files),
        "exact_duplicate_groups": len(exact_dupes),
        "exact_duplicate_files": sum(len(v) - 1 for v in exact_dupes.values()),
        "near_duplicate_groups (phash, images only)": len(near_dupes),
        "phash_available": HAVE_PHASH,
        "moved_to_quarantine": moved,
        "dry_run": not args.apply,
        "exact_duplicates": exact_dupes,
        "near_duplicates": near_dupes,
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k not in ("exact_duplicates", "near_duplicates")}, indent=2))


if __name__ == "__main__":
    main()

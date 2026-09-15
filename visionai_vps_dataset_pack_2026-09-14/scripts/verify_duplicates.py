#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import json
from collections import defaultdict
from pathlib import Path

EXTS = {".jpg",".jpeg",".png",".bmp",".webp",".mp4",".mov",".avi",".mkv",".webm",".m4v",".npy",".npz"}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(4 * 1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    p = argparse.ArgumentParser(description="Exact-duplicate audit before train/val/test splitting.")
    p.add_argument("root", type=Path)
    p.add_argument("--out", type=Path, required=True)
    args = p.parse_args()

    groups = defaultdict(list)
    files = [x for x in args.root.rglob("*") if x.is_file() and x.suffix.lower() in EXTS]
    for idx, path in enumerate(files, 1):
        digest = sha256(path)
        groups[digest].append(str(path))
        if idx % 100 == 0:
            print(f"[HASH] {idx}/{len(files)}")

    duplicates = {k: v for k, v in groups.items() if len(v) > 1}
    report = {
        "files_hashed": len(files),
        "unique_hashes": len(groups),
        "duplicate_hash_groups": len(duplicates),
        "duplicate_groups": duplicates,
        "rule": "Do not allow identical hashes across train/val/test. Also group adjacent frames by original clip/session."
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({k: report[k] for k in ("files_hashed","unique_hashes","duplicate_hash_groups")}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

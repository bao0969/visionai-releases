"""Training-data provenance audit: what the repository can still prove.

Two commands, standard library only, and nothing from a model file is ever
executed (checkpoints are read as zip archives and scanned for printable
strings; ONNX files are scanned for Ultralytics metadata strings).

``inventory`` writes a JSON summary of the evidence held in Git:
  * SHA-256 of every shipped model versus the hash the repository declares;
  * the "trained on <data.yaml>" and export date Ultralytics embeds in ONNX;
  * Git LFS pointers for trained checkpoints, and, when the LFS object is
    present locally, the dataset path and timestamp stored in the checkpoint;
  * per-source counts of the VPS per-file SHA-256 list;
  * per-family counts of the knife-v4 locked TEST receipt.

``rehash`` compares a freshly re-downloaded copy of a public dataset with a
stored per-file SHA-256 list, so the same bytes can be shown to have been used
even after the original disk was erased:

    python -m training.provenance_audit rehash \
      --list reports/vps-2026-09-15/dataset-sha256.txt.gz \
      --prefix datasets/external/vps-pack/gmdcsa24-fall/<...>-d3edb5d/ \
      --root  <fresh checkout of the publisher's repository at d3edb5d>

A match proves byte identity with what was hashed on the training machine on
the recorded date; it does not by itself prove which split each file entered.
The split files, receipts and reports do that.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import subprocess
import sys
import zipfile
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CHUNK = 1 << 20
PRINTABLE = re.compile(rb"[ -~]{4,}")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(CHUNK), b""):
            digest.update(block)
    return digest.hexdigest()


def read_hash_list(path: Path) -> dict[str, str]:
    """Parse ``sha256sum`` output (optionally gzip) into {relative path: sha}."""
    opener = gzip.open if path.suffix == ".gz" else open
    entries: dict[str, str] = {}
    with opener(path, "rt", encoding="utf-8", errors="surrogateescape") as handle:
        for line in handle:
            line = line.rstrip("\n")
            if not line:
                continue
            digest, _, name = line.partition("  ")
            if len(digest) != 64 or not name:
                raise ValueError(f"not a sha256sum line: {line[:120]!r}")
            entries[name.lstrip("*")] = digest.lower()
    return entries


def rehash(entries: dict[str, str], prefix: str, root: Path) -> dict:
    """Compare files under ``root`` with list entries that start with ``prefix``."""
    expected = {name[len(prefix):]: digest for name, digest in entries.items() if name.startswith(prefix)}
    present = {p.relative_to(root).as_posix(): p for p in root.rglob("*") if p.is_file() and ".git" not in p.relative_to(root).parts}
    matched, mismatched, missing = [], [], []
    for rel, digest in sorted(expected.items()):
        path = present.get(rel)
        if path is None:
            missing.append(rel)
        elif sha256_file(path) == digest:
            matched.append(rel)
        else:
            mismatched.append(rel)
    extra = sorted(set(present) - set(expected))
    return {
        "prefix": prefix,
        "expected_files": len(expected),
        "matched": len(matched),
        "mismatched": mismatched,
        "missing": missing,
        "extra_in_fresh_copy": extra,
        "verdict": "MATCH" if expected and not mismatched and len(matched) == len(expected) else
                   ("MATCH_EXCEPT_MISSING" if expected and not mismatched and matched else "NO_MATCH"),
    }


def onnx_metadata(path: Path) -> dict:
    """Ultralytics writes description/date/version as ONNX metadata near the file end."""
    with path.open("rb") as handle:
        handle.seek(max(0, path.stat().st_size - 16384))
        tail = handle.read()
    strings = [m.group().decode("ascii") for m in PRINTABLE.finditer(tail)]
    out: dict[str, str] = {}
    for i, text in enumerate(strings):
        if "model trained on" in text and "description" not in out:
            out["description"] = text.rstrip("r").lstrip("bu").strip()
        if text in ("date", "version") and i + 1 < len(strings) and text not in out:
            out[text] = strings[i + 1].rstrip("r=").strip()
    return out


def checkpoint_strings(path: Path) -> dict:
    """Dataset path and save note from an Ultralytics .pt, read without unpickling."""
    with zipfile.ZipFile(path) as archive:
        name = next(n for n in archive.namelist() if n.endswith("data.pkl"))
        blob = archive.read(name)
    strings = [m.group().decode("ascii") for m in PRINTABLE.finditer(blob)]
    data = [s.rstrip("rq") for s in strings if s.rstrip("rq").endswith("data.yaml")]
    notes = [s.rstrip("r?I8") for s in strings if s.startswith(("checkpoint:", "chore:", "VisionAI"))]
    return {"data_yaml": sorted(set(data)), "notes": notes[:3]}


def lfs_pointer(path: Path) -> dict | None:
    if path.stat().st_size > 1024:
        return None
    text = path.read_text(encoding="utf-8", errors="replace")
    oid = re.search(r"oid sha256:([0-9a-f]{64})", text)
    size = re.search(r"size (\d+)", text)
    if not oid:
        return None
    return {"oid": oid.group(1), "size": int(size.group(1)) if size else None}


def git(*args: str) -> str:
    try:
        return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return ""


def shipped_models() -> list[dict]:
    manifest = json.loads((ROOT / "public/models/manifest.json").read_text(encoding="utf-8"))
    declared = {
        "public/models/knife/model.onnx": manifest["knife"]["sha256"],
        "public/models/phone-verifier/model.onnx": manifest["phoneVerifier"]["sha256"],
        "public/models/coco/model.onnx": manifest["phone"]["sha256"],
        "public/models/action-shadow/model.json":
            json.loads((ROOT / "reports/fall-transition-20261125/verification.json").read_text())["model_sha256"],
    }
    attribution = (ROOT / "public/models/face/ATTRIBUTION.md").read_text(encoding="utf-8")
    for name in ("yunet-2023mar.onnx", "sface-2021dec.onnx"):
        found = re.search(rf"`{re.escape(name)}`.*?`([0-9a-f]{{64}})`", attribution)
        if found:
            declared[f"public/models/face/{name}"] = found.group(1)
    rows = []
    for rel, want in declared.items():
        path = ROOT / rel
        got = sha256_file(path)
        row = {"file": rel, "bytes": path.stat().st_size, "sha256": got, "declared_sha256": want,
               "hash_matches_declaration": got == want,
               "path_first_added": (git("log", "--diff-filter=A", "--format=%h %aI", "--", rel).splitlines() or [None])[-1],
               "last_commit": git("log", "-1", "--format=%h %aI %s", "--", rel) or None}
        if rel.endswith(".onnx") and (meta := onnx_metadata(path)):
            row["embedded_metadata"] = meta
        rows.append(row)
    return rows


def lfs_checkpoints() -> list[dict]:
    rows = []
    for path in sorted([*ROOT.glob("runs/**/*.pt"), *ROOT.glob("artifacts/**/*.onnx")]):
        pointer = lfs_pointer(path)
        if not pointer:
            continue
        rel = path.relative_to(ROOT).as_posix()
        row = {"file": rel, **pointer, "commit": git("log", "-1", "--format=%h %aI", "--", rel) or None}
        obj = ROOT / ".git/lfs/objects" / pointer["oid"][:2] / pointer["oid"][2:4] / pointer["oid"]
        if obj.is_file():
            row["local_object_sha256_ok"] = sha256_file(obj) == pointer["oid"]
            if path.suffix == ".pt" and row["local_object_sha256_ok"]:
                row["embedded"] = checkpoint_strings(obj)
        else:
            row["local_object_sha256_ok"] = None  # fetch with `git lfs fetch --include=<file>`
        args = path.parents[1] / "args.yaml"
        if args.is_file():
            row["args"] = {k: v for k, v in (line.split(":", 1) for line in args.read_text().splitlines() if ":" in line)
                           if k in ("data", "model", "epochs", "imgsz", "pretrained", "project", "name")}
            row["args"] = {k: v.strip() for k, v in row["args"].items()}
        rows.append(row)
    return rows


def vps_hash_summary() -> dict:
    entries = read_hash_list(ROOT / "reports/vps-2026-09-15/dataset-sha256.txt.gz")
    per_source = Counter(name.split("/")[3] if name.count("/") >= 3 else name for name in entries)
    return {"list": "reports/vps-2026-09-15/dataset-sha256.txt.gz", "files": len(entries),
            "per_source": dict(per_source.most_common()),
            "git_head_on_vps": (ROOT / "reports/vps-2026-09-15/git-head.txt").read_text().strip()}


def knife_v4_receipt() -> dict:
    receipt = json.loads((ROOT / "reports/knife-v4/test-receipt.json").read_text(encoding="utf-8"))
    rows = receipt["models"]["student"]["result"]["per_image"]
    plan = json.loads((ROOT / "reports/knife-v4/student-plan.json").read_text(encoding="utf-8"))
    return {"time": receipt["time"], "dataset": plan["dataset"],
            "dataset_manifest_sha256": plan["dataset_manifest_sha256"], "split_sizes": plan["summary"],
            "test_rows": len(rows), "test_kinds": dict(Counter(r["kind"] for r in rows)),
            "test_source_prefix": dict(Counter(Path(r["image"].replace("\\", "/")).name.split("-")[1] for r in rows))}


def inventory() -> dict:
    return {
        "repository_head": git("rev-parse", "HEAD"),
        "first_commit": git("log", "--reverse", "--format=%h %aI %an %s").splitlines()[:1],
        "shallow_clone": git("rev-parse", "--is-shallow-repository") == "true",
        "shipped_models": shipped_models(),
        "lfs_checkpoints": lfs_checkpoints(),
        "vps_dataset_hash_list": vps_hash_summary(),
        "knife_v4_locked_test": knife_v4_receipt(),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    inv = sub.add_parser("inventory")
    inv.add_argument("--out", type=Path)
    re_ = sub.add_parser("rehash")
    re_.add_argument("--list", type=Path, required=True)
    re_.add_argument("--prefix", required=True)
    re_.add_argument("--root", type=Path, required=True)
    re_.add_argument("--out", type=Path)
    args = parser.parse_args(argv)
    if args.command == "inventory":
        result = inventory()
    else:
        result = rehash(read_hash_list(args.list), args.prefix, args.root)
        result["list"] = args.list.as_posix()
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text + "\n", encoding="utf-8")
    print(text if not args.out else f"wrote {args.out}")
    if args.command == "rehash":
        return 0 if result["verdict"] == "MATCH" else 1
    return 0 if all(m["hash_matches_declaration"] for m in result["shipped_models"]) else 1


if __name__ == "__main__":
    sys.exit(main())

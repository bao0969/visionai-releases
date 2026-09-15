#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

import requests
from tqdm import tqdm

PACK_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_REGISTRY = PACK_ROOT / "source_registry.json"

CORE = {"fpi-det", "cap-val", "sphar-permissive", "od-weapon-detection", "dfire", "gmdcsa24-fall"}
EXTENDED = CORE | {"human-activity-v3", "simuletic-knife-synthetic"}
LARGE = EXTENDED | {"otw"}
RESEARCH = {"us-real-cctv-weapons", "rwf2000", "xd-violence", "retails", "tsetfall", "cctv-smoking", "project-sentinel-index"}
NONCOMMERCIAL_POLICIES = {
    "noncommercial-research-only",
    "research-only-and-restricted",
}
BLOCKED_POLICIES = {"blocked-until-terms-confirmed"}
ARCHIVE_SUFFIXES = (".zip", ".tar", ".tar.gz", ".tgz", ".tar.bz2", ".tbz2")


def load_registry(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def md5sum(path: Path) -> str:
    h = hashlib.md5()  # noqa: S324 - only upstream file-integrity check
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def safe_extract_zip(path: Path, dest: Path) -> None:
    dest = dest.resolve()
    with zipfile.ZipFile(path) as z:
        for member in z.infolist():
            target = (dest / member.filename).resolve()
            if dest not in target.parents and target != dest:
                raise RuntimeError(f"unsafe zip member: {member.filename}")
        z.extractall(dest)


def safe_extract_tar(path: Path, dest: Path) -> None:
    dest = dest.resolve()
    with tarfile.open(path) as t:
        for member in t.getmembers():
            target = (dest / member.name).resolve()
            if dest not in target.parents and target != dest:
                raise RuntimeError(f"unsafe tar member: {member.name}")
        t.extractall(dest)


def extract_archives_under(dest: Path) -> None:
    for p in list(dest.rglob("*")):
        if not p.is_file():
            continue
        low = p.name.lower()
        try:
            if low.endswith(".zip"):
                out = p.parent / (p.stem + "_extracted")
                out.mkdir(parents=True, exist_ok=True)
                safe_extract_zip(p, out)
                print(f"[EXTRACT] {p} -> {out}")
            elif any(low.endswith(s) for s in (".tar", ".tar.gz", ".tgz", ".tar.bz2", ".tbz2")):
                name = p.name
                for suf in (".tar.gz", ".tar.bz2", ".tgz", ".tbz2", ".tar"):
                    if name.lower().endswith(suf):
                        name = name[:-len(suf)]
                        break
                out = p.parent / (name + "_extracted")
                out.mkdir(parents=True, exist_ok=True)
                safe_extract_tar(p, out)
                print(f"[EXTRACT] {p} -> {out}")
        except (zipfile.BadZipFile, tarfile.TarError) as exc:
            print(f"[WARN] cannot extract {p}: {exc}")


def direct_download(url: str, dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 0:
        print(f"[REUSE] {dest}")
        return dest
    part = dest.with_suffix(dest.suffix + ".part")
    with requests.get(url, stream=True, timeout=(30, 120), allow_redirects=True) as r:
        r.raise_for_status()
        total = int(r.headers.get("content-length", 0))
        with part.open("wb") as f, tqdm(total=total or None, unit="B", unit_scale=True, desc=dest.name) as bar:
            for chunk in r.iter_content(1024 * 1024):
                if chunk:
                    f.write(chunk)
                    bar.update(len(chunk))
    os.replace(part, dest)
    return dest


def gdown_download(url: str, dest_dir: Path) -> None:
    try:
        import gdown
    except ImportError as exc:
        raise RuntimeError("gdown missing; install requirements-vps.txt") from exc
    dest_dir.mkdir(parents=True, exist_ok=True)
    print(f"[GDOWN] {url}")
    result = gdown.download(url=url, output=str(dest_dir) + os.sep, fuzzy=True, quiet=False)
    if not result:
        raise RuntimeError(f"gdown failed for {url}")


def zenodo_download(record_id: str, dest_dir: Path) -> None:
    dest_dir.mkdir(parents=True, exist_ok=True)
    api = f"https://zenodo.org/api/records/{record_id}"
    data = requests.get(api, timeout=30).json()
    files = data.get("files", [])
    if not files:
        raise RuntimeError(f"Zenodo record {record_id} has no files")
    for item in files:
        key = item.get("key") or item.get("filename")
        links = item.get("links") or {}
        url = links.get("content") or links.get("self")
        if not key or not url:
            print(f"[WARN] skipping malformed Zenodo file entry: {item}")
            continue
        direct_download(url, dest_dir / key)


def run_project_sphar(source: dict, dest_root: Path, limit: int) -> None:
    if not Path("training/prepare_external_cctv.py").exists():
        raise RuntimeError("Run this from the VisionAI repo root; training/prepare_external_cctv.py is missing.")
    classes = source["download"].get("default_classes", [])
    cmd = [
        sys.executable, "training/prepare_external_cctv.py", "fetch-sphar",
        "--out-root", str(dest_root),
        "--classes", *classes,
        "--limit-per-class", str(limit),
    ]
    print("[RUN]", " ".join(cmd))
    subprocess.run(cmd, check=True)


def git_clone(repo: str, dest: Path) -> None:
    if dest.exists():
        print(f"[REUSE] {dest}")
        return
    subprocess.run(["git", "clone", "--depth", "1", repo, str(dest)], check=True)


def kaggle_download(dataset: str, dest: Path) -> None:
    if not shutil.which("kaggle"):
        print(f"[SKIP] Kaggle CLI unavailable for {dataset}. Install requirements-vps.txt.")
        return
    if not (os.environ.get("KAGGLE_USERNAME") and os.environ.get("KAGGLE_KEY")) and not (Path.home() / ".kaggle" / "kaggle.json").exists():
        print(f"[SKIP] Kaggle credentials missing for {dataset}.")
        return
    dest.mkdir(parents=True, exist_ok=True)
    subprocess.run(["kaggle", "datasets", "download", "-d", dataset, "-p", str(dest), "--unzip"], check=True)


def manual(source: dict) -> None:
    print(f"[MANUAL] {source['id']} — {source['name']}")
    for url in source.get("download", {}).get("urls", []):
        print("         ", url)


def chosen_ids(preset: str) -> set[str]:
    if preset == "core":
        return set(CORE)
    if preset == "extended":
        return set(EXTENDED)
    if preset == "large":
        return set(LARGE)
    if preset == "research":
        return set(RESEARCH)
    if preset == "all":
        return {s["id"] for s in REGISTRY["sources"]}
    raise ValueError(preset)


def main() -> int:
    global REGISTRY
    p = argparse.ArgumentParser()
    p.add_argument("--registry", type=Path, default=DEFAULT_REGISTRY)
    p.add_argument("--preset", choices=["core", "extended", "large", "research", "all"], default="core")
    p.add_argument("--root", type=Path, default=Path("datasets/external/vps-pack"))
    p.add_argument("--extract", action="store_true")
    p.add_argument("--allow-noncommercial", action="store_true")
    p.add_argument("--allow-unverified-terms", action="store_true")
    p.add_argument("--include-large", action="store_true", help="Required for OTW 48GB")
    p.add_argument("--include-huge", action="store_true", help="Required for CAP full 288GB")
    p.add_argument("--sphar-limit-per-class", type=int, default=150)
    args = p.parse_args()

    REGISTRY = load_registry(args.registry)
    ids = chosen_ids(args.preset)
    by_id = {s["id"]: s for s in REGISTRY["sources"]}
    args.root.mkdir(parents=True, exist_ok=True)

    for sid in sorted(ids):
        s = by_id[sid]
        policy = s["commercial_policy"]
        if policy in NONCOMMERCIAL_POLICIES and not args.allow_noncommercial:
            print(f"[BLOCK] {sid}: {policy}; pass --allow-noncommercial for isolated R&D only.")
            continue
        if policy in BLOCKED_POLICIES and not args.allow_unverified_terms:
            print(f"[BLOCK] {sid}: terms not confirmed; pass --allow-unverified-terms only after you verify them.")
            continue
        if s["tier"] == "large" and not args.include_large:
            print(f"[SKIP] {sid}: large source; pass --include-large.")
            continue
        if s["tier"] == "huge" and not args.include_huge:
            print(f"[SKIP] {sid}: huge source; pass --include-huge.")
            continue

        d = s.get("download", {})
        dtype = d.get("type")
        dest = args.root / sid
        print(f"\n=== {sid}: {s['name']} ===")
        try:
            if dtype == "gdown":
                gdown_download(d["url"], dest)
            elif dtype == "direct":
                filename = d.get("filename") or Path(d["url"].split("?")[0]).name or "download.bin"
                path = direct_download(d["url"], dest / filename)
                if d.get("md5"):
                    actual = md5sum(path)
                    if actual.lower() != d["md5"].lower():
                        raise RuntimeError(f"MD5 mismatch for {path}: {actual} != {d['md5']}")
                    print(f"[OK] MD5 {actual}")
            elif dtype == "zenodo":
                zenodo_download(str(d["record_id"]), dest)
            elif dtype == "project_sphar":
                run_project_sphar(s, args.root, args.sphar_limit_per_class)
            elif dtype == "kaggle":
                kaggle_download(d["dataset"], dest)
            elif dtype == "git_clone":
                git_clone(d["repo"], dest)
            else:
                manual(s)

            if args.extract and dest.exists():
                extract_archives_under(dest)
        except Exception as exc:
            print(f"[ERROR] {sid}: {exc}")

    print("\n[DONE] Review output and licenses before training.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

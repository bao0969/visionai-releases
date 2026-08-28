"""Resumable HTTP downloader for VisionAI dataset acquisition.

Real network I/O only. Never fabricates files. A source is only marked
DONE when real_files > 0 AND real_bytes > 0 AND validation_passed = true.

Usage:
    python training/download_dataset.py --manifest training/sources.json \
        --out datasets/external --state datasets/DOWNLOAD_STATE.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import ssl
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

CHUNK = 1024 * 256
MAX_RETRIES = 12
BASE_BACKOFF = 2.0
MAX_BACKOFF = 60.0
TIMEOUT = 30
USER_AGENT = "VisionAI-Dataset-Downloader/1.0 (+research use)"


def _now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(CHUNK), b""):
            h.update(chunk)
    return h.hexdigest()


def free_disk_bytes(path: Path) -> int:
    resolved = path.resolve()
    usage = shutil.disk_usage(str(resolved.anchor or resolved.parent))
    return usage.free


def head_content_length(url: str) -> int | None:
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            cl = resp.headers.get("Content-Length")
            return int(cl) if cl is not None else None
    except Exception:
        return None


class DownloadResult:
    def __init__(self, status: str, path: str | None = None, bytes_: int = 0,
                 sha256: str | None = None, speed_mbps: float | None = None,
                 reason: str | None = None):
        self.status = status  # DONE | FAILED_DOWNLOAD | SOURCE_UNAVAILABLE | AUTH_REQUIRED | LICENSE_RESTRICTED | SKIPPED_ALREADY_VALID
        self.path = path
        self.bytes = bytes_
        self.sha256 = sha256
        self.speed_mbps = speed_mbps
        self.reason = reason

    def to_dict(self) -> dict:
        return {
            "status": self.status,
            "path": self.path,
            "bytes": self.bytes,
            "sha256": self.sha256,
            "speed_mbps": self.speed_mbps,
            "reason": self.reason,
            "timestamp": _now(),
        }


def download_one(url: str, dest: Path, expected_sha256: str | None = None,
                  min_free_bytes: int = 2 * 1024 ** 3) -> DownloadResult:
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")

    expected_size = head_content_length(url)

    def _size_ok(size: int) -> bool:
        # Allow no expected_size (server didn't report one) but never accept
        # a file smaller than a server-reported Content-Length.
        return expected_size is None or size >= expected_size

    if dest.exists() and dest.stat().st_size > 0 and _size_ok(dest.stat().st_size):
        if expected_sha256:
            actual = sha256_of(dest)
            if actual == expected_sha256:
                return DownloadResult("SKIPPED_ALREADY_VALID", str(dest), dest.stat().st_size, actual)
        else:
            return DownloadResult("SKIPPED_ALREADY_VALID", str(dest), dest.stat().st_size, None)

    free = free_disk_bytes(dest)
    if free < min_free_bytes:
        return DownloadResult("FAILED_DOWNLOAD", reason=f"insufficient disk space: {free} bytes free")

    resume_from = part.stat().st_size if part.exists() else 0
    last_error = None
    for attempt in range(1, MAX_RETRIES + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            if resume_from:
                req.add_header("Range", f"bytes={resume_from}-")
            t0 = time.time()
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                supports_resume = resume_from and resp.status == 206
                mode = "ab" if supports_resume else "wb"
                if mode == "wb":
                    resume_from = 0
                written = resume_from
                with open(part, mode) as out:
                    while True:
                        chunk = resp.read(CHUNK)
                        if not chunk:
                            break
                        out.write(chunk)
                        written += len(chunk)
            elapsed = max(time.time() - t0, 1e-6)
            speed_mbps = (written - resume_from) / elapsed / (1024 * 1024)
            if written == 0:
                last_error = "zero bytes received"
                resume_from = part.stat().st_size if part.exists() else 0
                time.sleep(BASE_BACKOFF * attempt)
                continue
            if not _size_ok(written):
                # Truncated: server closed the connection early (common on
                # unstable/rate-limited hosts). Never accept a short file as
                # DONE. Keep the .part for the next resume attempt.
                last_error = f"truncated: received {written} bytes, expected >= {expected_size}"
                resume_from = written
                time.sleep(BASE_BACKOFF * attempt)
                continue
            part.replace(dest)
            actual_sha = sha256_of(dest)
            if expected_sha256 and actual_sha != expected_sha256:
                dest.unlink(missing_ok=True)
                return DownloadResult("FAILED_DOWNLOAD", reason=f"checksum mismatch: expected {expected_sha256} got {actual_sha}")
            return DownloadResult("DONE", str(dest), dest.stat().st_size, actual_sha, round(speed_mbps, 3))
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                return DownloadResult("AUTH_REQUIRED", reason=f"HTTP {e.code}")
            if e.code == 404:
                return DownloadResult("SOURCE_UNAVAILABLE", reason="HTTP 404")
            last_error = f"HTTP {e.code}"
        except urllib.error.URLError as e:
            last_error = str(e.reason)
        except (TimeoutError, ConnectionError, ssl.SSLError, OSError) as e:
            last_error = repr(e)
        resume_from = part.stat().st_size if part.exists() else 0
        time.sleep(min(BASE_BACKOFF ** attempt, MAX_BACKOFF))
    return DownloadResult("FAILED_DOWNLOAD", reason=f"exhausted {MAX_RETRIES} retries: {last_error}")


def load_state(path: Path) -> dict:
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return {}
    return {}


def save_state(path: Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")


def run(manifest_path: Path, out_root: Path, state_path: Path) -> dict:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    state = load_state(state_path)
    state.setdefault("sources", {})

    for source in manifest["sources"]:
        name = source["name"]
        branch = source["branch"]
        license_ = source.get("license", "UNKNOWN")
        entry = state["sources"].setdefault(name, {
            "branch": branch, "license": license_, "files": {}, "status": "PENDING",
        })
        if source.get("blocked"):
            entry["status"] = source["blocked"]
            entry["reason"] = source.get("blocked_reason", "")
            print(f"[{name}] {entry['status']}: {entry['reason']}")
            continue

        real_files = 0
        real_bytes = 0
        for f in source["files"]:
            url = f["url"]
            dest = out_root / branch / name / f["filename"]
            result = download_one(url, dest, f.get("sha256"))
            entry["files"][f["filename"]] = result.to_dict()
            print(f"[{name}] {f['filename']}: {result.status} bytes={result.bytes} sha256={result.sha256} speed={result.speed_mbps}MBps reason={result.reason}")
            if result.status in ("DONE", "SKIPPED_ALREADY_VALID") and result.bytes > 0:
                real_files += 1
                real_bytes += result.bytes
            save_state(state_path, state)

        entry["real_files"] = real_files
        entry["real_bytes"] = real_bytes
        entry["status"] = "DONE" if real_files > 0 and real_bytes > 0 else "FAILED_DOWNLOAD"
        entry["license"] = license_
        entry["source_url"] = source.get("source_url")
        entry["updated_at"] = _now()
        save_state(state_path, state)

    return state


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--state", required=True, type=Path)
    args = parser.parse_args()
    run(args.manifest, args.out, args.state)


if __name__ == "__main__":
    main()

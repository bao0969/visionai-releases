"""Resumable HTTP downloader for VisionAI dataset acquisition.

Real network I/O only. Never fabricates files. DONE requires every selected file
with nonzero bytes and a matching trusted source SHA-256. Files with no pinned
checksum remain UNVERIFIED and never count as validated training inputs.

Usage:
    python training/download_dataset.py --manifest training/sources.json \
        --out datasets/external --state datasets/DOWNLOAD_STATE.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import tempfile
import shutil
import ssl
import time
import urllib.error
import urllib.request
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
    if expected_sha256 is not None:
        if not re.fullmatch(r"[0-9a-fA-F]{64}", expected_sha256):
            raise ValueError("expected_sha256 must be a complete SHA-256")
        expected_sha256 = expected_sha256.lower()
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    expected_size = head_content_length(url)

    def size_ok(size: int) -> bool:
        return expected_size is None or size == expected_size

    def publish() -> DownloadResult:
        size = part.stat().st_size
        actual = sha256_of(part)
        if expected_sha256 and actual != expected_sha256:
            part.unlink(missing_ok=True)
            return DownloadResult("FAILED_DOWNLOAD", reason="checksum mismatch; existing destination preserved")
        with part.open("r+b") as staged:
            os.fsync(staged.fileno())
        # The destination is never visible until the staged bytes have been checked.
        os.replace(part, dest)
        status = "DONE" if expected_sha256 else "UNVERIFIED"
        return DownloadResult(status, str(dest), size, actual,
                              reason=None if expected_sha256 else "source has no trusted SHA-256")

    if dest.exists() and dest.stat().st_size > 0:
        actual = sha256_of(dest)
        if expected_sha256 and actual == expected_sha256:
            return DownloadResult("SKIPPED_ALREADY_VALID", str(dest), dest.stat().st_size, actual)
        # A length, even one from HEAD, cannot certify existing bytes.
        if expected_sha256 is None:
            return DownloadResult("UNVERIFIED", str(dest), dest.stat().st_size, actual,
                                  reason="existing file has no trusted SHA-256")
    if free_disk_bytes(dest) < min_free_bytes:
        return DownloadResult("FAILED_DOWNLOAD", reason="insufficient disk space")
    if part.exists() and expected_sha256 and sha256_of(part) == expected_sha256:
        return publish()  # A completed stage must not get stuck in HTTP 416 retries.
    # Only a final trusted digest makes resuming an old prefix safe. Without one
    # restart from byte zero; never join prefixes from different source revisions.
    resume_from = part.stat().st_size if part.exists() and expected_sha256 else 0
    if expected_size is not None and resume_from >= expected_size:
        resume_from = 0
    last_error = None
    for attempt in range(1, MAX_RETRIES + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            if resume_from:
                req.add_header("Range", f"bytes={resume_from}-")
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                supports_resume = bool(resume_from and resp.status == 206)
                if resp.status == 206:
                    match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", resp.headers.get("Content-Range", ""))
                    if not match or int(match[1]) != resume_from or int(match[2]) + 1 != int(match[3]):
                        return DownloadResult("FAILED_DOWNLOAD", reason="invalid Content-Range; destination preserved")
                    if expected_size is not None and expected_size != int(match[3]):
                        return DownloadResult("FAILED_DOWNLOAD", reason="source size changed during resume")
                    expected_size = int(match[3])
                elif resp.status != 200:
                    return DownloadResult("FAILED_DOWNLOAD", reason=f"unexpected HTTP {resp.status}")
                mode = "ab" if supports_resume else "wb"
                if mode == "wb":
                    resume_from = 0
                    length = resp.headers.get("Content-Length")
                    if length is not None:
                        length = int(length)
                        if expected_size is not None and length != expected_size:
                            return DownloadResult("FAILED_DOWNLOAD", reason="source size changed between HEAD and GET")
                        expected_size = length
                written = resume_from
                with part.open(mode) as out:
                    while chunk := resp.read(CHUNK):
                        out.write(chunk)
                        written += len(chunk)
                    out.flush()
                    os.fsync(out.fileno())
            if written == 0 or not size_ok(written):
                last_error = f"incomplete or oversized download: received {written}, expected {expected_size}"
            else:
                return publish()
        except urllib.error.HTTPError as error:
            if error.code in (401, 403):
                return DownloadResult("AUTH_REQUIRED", reason=f"HTTP {error.code}")
            if error.code == 404:
                return DownloadResult("SOURCE_UNAVAILABLE", reason="HTTP 404")
            last_error = f"HTTP {error.code}"
        except (urllib.error.URLError, TimeoutError, ConnectionError, ssl.SSLError, OSError, ValueError) as error:
            last_error = type(error).__name__
        resume_from = part.stat().st_size if part.exists() and expected_sha256 else 0
        if expected_size is not None and resume_from >= expected_size:
            resume_from = 0
        if attempt < MAX_RETRIES:
            time.sleep(min(BASE_BACKOFF ** attempt, MAX_BACKOFF))
    return DownloadResult("FAILED_DOWNLOAD", reason=f"exhausted {MAX_RETRIES} retries: {last_error}")


def load_state(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise ValueError("Download state is corrupt; preserve and repair it before continuing") from error
    if not isinstance(state, dict) or not isinstance(state.get("sources", {}), dict):
        raise ValueError("Download state has an invalid shape")
    return state


def save_state(path: Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                         prefix=f".{path.name}.", suffix=".tmp", delete=False) as output:
            temporary = Path(output.name)
            json.dump(state, output, indent=2, ensure_ascii=False)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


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
            dest = (out_root / branch / name / f["filename"]).resolve()
            if not dest.is_relative_to(out_root.resolve()):
                raise ValueError("Source manifest destination escapes the output root")
            result = download_one(url, dest, f.get("sha256"))
            entry["files"][f["filename"]] = result.to_dict()
            print(f"[{name}] {f['filename']}: {result.status} bytes={result.bytes} sha256={result.sha256} speed={result.speed_mbps}MBps reason={result.reason}")
            if result.status in ("DONE", "SKIPPED_ALREADY_VALID") and result.bytes > 0:
                real_files += 1
                real_bytes += result.bytes
            save_state(state_path, state)

        entry["real_files"] = real_files
        entry["real_bytes"] = real_bytes
        outcomes = [entry["files"][item["filename"]]["status"] for item in source["files"]]
        entry["status"] = ("DONE" if outcomes and all(value in ("DONE", "SKIPPED_ALREADY_VALID") for value in outcomes)
                           else "UNVERIFIED" if "UNVERIFIED" in outcomes else "FAILED_DOWNLOAD")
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

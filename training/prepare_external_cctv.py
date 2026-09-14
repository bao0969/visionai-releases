#!/usr/bin/env python
"""Curate real/security-camera datasets for VisionAI without contaminating ground truth.

The tool has three jobs:
1. describe vetted external sources and their license gates;
2. fetch a small, source-license-filtered SPHAR subset directly from GitHub;
3. turn local downloaded media into the candidate JSONL consumed by
   ``training/locateanything_teacher.py``.

LocateAnything is a *teacher/reviewer aid*, not the source of truth. Official
source annotations remain separate and teacher output must never overwrite them.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Iterator

REGISTRY_PATH = Path(__file__).with_name("real_cctv_sources.json")
DEFAULT_DATA_ROOT = Path("datasets/external/real-cctv")
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
VIDEO_EXTENSIONS = {".mp4", ".mov", ".avi", ".mkv", ".webm"}
SPHAR_DEFAULT_CLASSES = ("hitting", "sitting", "walking", "running", "neutral")
GITHUB_API = "https://api.github.com"
USER_AGENT = "VisionAI-real-cctv-preparer/1.0"


class SourcePolicyError(RuntimeError):
    """Raised when a source violates the default production-compatible policy."""


@dataclass(frozen=True)
class SourceSpec:
    id: str
    name: str
    github_repo: str
    domain: str
    media_kind: str
    labels: tuple[str, ...]
    annotation_status: str
    license: str
    commercial_use: str
    default_enabled: bool
    size_note: str
    acquisition: dict
    recommended_use: tuple[str, ...]
    checksum: str | None = None

    @property
    def research_only(self) -> bool:
        return self.commercial_use == "research-only"


def load_registry(path: Path = REGISTRY_PATH) -> dict[str, SourceSpec]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    sources: dict[str, SourceSpec] = {}
    for item in raw.get("sources", []):
        spec = SourceSpec(
            id=item["id"],
            name=item["name"],
            github_repo=item["github_repo"],
            domain=item["domain"],
            media_kind=item["media_kind"],
            labels=tuple(item.get("labels", [])),
            annotation_status=item["annotation_status"],
            license=item["license"],
            commercial_use=item["commercial_use"],
            default_enabled=bool(item.get("default_enabled", False)),
            size_note=item.get("size_note", ""),
            acquisition=dict(item.get("acquisition", {})),
            recommended_use=tuple(item.get("recommended_use", [])),
            checksum=item.get("checksum"),
        )
        if spec.id in sources:
            raise ValueError(f"duplicate source id: {spec.id}")
        sources[spec.id] = spec
    return sources


def require_source_allowed(spec: SourceSpec, allow_research_only: bool = False) -> None:
    if spec.research_only and not allow_research_only:
        raise SourcePolicyError(
            f"{spec.id} is research-only/non-commercial. "
            "Pass --allow-research-only only for isolated research/benchmark work."
        )


def default_sources(registry: dict[str, SourceSpec]) -> list[SourceSpec]:
    return [spec for spec in registry.values() if spec.default_enabled and not spec.research_only]


def sphar_allowed_prefixes(spec: SourceSpec) -> dict[str, str]:
    prefixes = spec.acquisition.get("allowed_prefixes") or {}
    if not isinstance(prefixes, dict) or not prefixes:
        raise ValueError("SPHAR source has no allowed_prefixes policy")
    return {str(prefix): str(license_note) for prefix, license_note in prefixes.items()}


def classify_sphar_file(filename: str, spec: SourceSpec) -> tuple[str, str] | None:
    lower = filename.lower()
    for prefix, license_note in sphar_allowed_prefixes(spec).items():
        if lower.startswith(prefix.lower()):
            return prefix, license_note
    return None


def _http_json(url: str) -> object:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/vnd.github+json"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:  # noqa: S310 - vetted GitHub API URL
            return json.load(response)
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"HTTP {exc.code} while reading {url}") from exc


def _download(url: str, destination: Path, expected_size: int | None = None) -> bool:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists() and (expected_size is None or destination.stat().st_size == expected_size):
        return False
    part = destination.with_suffix(destination.suffix + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=60) as response, part.open("wb") as output:  # noqa: S310
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                output.write(chunk)
    except Exception:
        part.unlink(missing_ok=True)
        raise
    if expected_size is not None and part.stat().st_size != expected_size:
        actual = part.stat().st_size
        part.unlink(missing_ok=True)
        raise RuntimeError(f"size mismatch for {destination.name}: expected {expected_size}, got {actual}")
    os.replace(part, destination)
    return True


def fetch_sphar_subset(
    spec: SourceSpec,
    out_root: Path,
    classes: Iterable[str],
    limit_per_class: int,
) -> dict:
    """Download only SPHAR files whose filename proves a compatible upstream source."""
    if limit_per_class <= 0:
        raise ValueError("limit_per_class must be positive")
    branch = spec.acquisition.get("branch", "master")
    downloaded = 0
    reused = 0
    skipped_license = 0
    selected: list[dict] = []

    for class_name in classes:
        api_url = (
            f"{GITHUB_API}/repos/{spec.github_repo}/contents/videos/{class_name}?ref={branch}"
        )
        listing = _http_json(api_url)
        if not isinstance(listing, list):
            raise RuntimeError(f"unexpected GitHub response for SPHAR class {class_name}")
        accepted = 0
        for entry in listing:
            if not isinstance(entry, dict) or entry.get("type") != "file":
                continue
            name = str(entry.get("name", ""))
            if Path(name).suffix.lower() not in VIDEO_EXTENSIONS:
                continue
            classified = classify_sphar_file(name, spec)
            if classified is None:
                skipped_license += 1
                continue
            if accepted >= limit_per_class:
                continue
            raw_url = entry.get("download_url")
            if not raw_url:
                continue
            prefix, license_note = classified
            destination = out_root / spec.id / class_name / name
            changed = _download(str(raw_url), destination, int(entry["size"]) if entry.get("size") is not None else None)
            downloaded += int(changed)
            reused += int(not changed)
            accepted += 1
            selected.append(
                {
                    "path": str(destination),
                    "class": class_name,
                    "upstream_prefix": prefix,
                    "upstream_license": license_note,
                    "source_sha": entry.get("sha"),
                }
            )

    manifest = {
        "schema_version": "1.0",
        "source_id": spec.id,
        "github_repo": spec.github_repo,
        "license_policy": "only filenames matching allowed upstream prefixes were downloaded",
        "files": selected,
    }
    manifest_path = out_root / spec.id / "source-manifest.json"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return {
        "downloaded": downloaded,
        "reused": reused,
        "selected": len(selected),
        "skipped_license": skipped_license,
        "manifest": str(manifest_path),
    }


def media_files(root: Path) -> list[Path]:
    if not root.exists():
        raise FileNotFoundError(root)
    extensions = IMAGE_EXTENSIONS | VIDEO_EXTENSIONS
    return sorted(path for path in root.rglob("*") if path.is_file() and path.suffix.lower() in extensions)


def _short_hash(path: Path) -> str:
    """Fast stable media fingerprint without rereading multi-GB archives/clips."""
    size = path.stat().st_size
    hasher = hashlib.sha256(str(size).encode("ascii"))
    window = 2 * 1024 * 1024
    with path.open("rb") as handle:
        hasher.update(handle.read(window))
        if size > window * 2:
            handle.seek(max(0, size - window))
            hasher.update(handle.read(window))
    return hasher.hexdigest()[:16]


def _video_duration_ms(path: Path) -> float:
    try:
        import cv2
    except ImportError as exc:  # pragma: no cover - environment-specific dependency
        raise RuntimeError(
            "OpenCV is required to sample video candidates; install opencv-python-headless"
        ) from exc
    capture = cv2.VideoCapture(str(path))
    if not capture.isOpened():
        raise ValueError(f"cannot open video: {path}")
    try:
        fps = float(capture.get(cv2.CAP_PROP_FPS))
        frames = float(capture.get(cv2.CAP_PROP_FRAME_COUNT))
        if fps <= 0 or frames <= 0:
            return 0.0
        return frames / fps * 1000.0
    finally:
        capture.release()


def _sample_times(duration_ms: float, interval_sec: float, max_samples: int) -> list[int]:
    if interval_sec <= 0:
        raise ValueError("sample interval must be positive")
    if max_samples <= 0:
        raise ValueError("max samples must be positive")
    if duration_ms <= 0:
        return [0]
    interval_ms = interval_sec * 1000.0
    # Trimmed action clips often place the activity away from the exact first frame.
    start = min(duration_ms * 0.10, interval_ms / 2)
    result: list[int] = []
    t = start
    while t < duration_ms and len(result) < max_samples:
        result.append(round(t))
        t += interval_ms
    return result or [round(duration_ms / 2)]


def infer_source_label(path: Path, source_id: str) -> str | None:
    if source_id == "sphar-permissive":
        # Expected layout: .../sphar-permissive/<class>/<clip>.mp4
        return path.parent.name
    return None


def behavior_candidates_for_label(label: str | None) -> list[str]:
    mapping = {
        "hitting": ["fighting", "punching"],
        "sitting": ["posture"],
        "walking": ["posture", "activity"],
        "running": ["activity"],
        "neutral": ["posture", "phone_use", "knife"],
    }
    return mapping.get(label or "", ["posture", "phone_use", "knife"])


def build_candidate_records(
    paths: Iterable[Path],
    spec: SourceSpec,
    sample_interval_sec: float,
    max_samples_per_video: int,
) -> Iterator[dict]:
    """Yield teacher candidates without turning source/teacher labels into ground truth."""
    for path in paths:
        source_label = infer_source_label(path, spec.id)
        content_hash = _short_hash(path)
        provenance = {
            "source": spec.name,
            "source_id": spec.id,
            "github_repo": spec.github_repo,
            "license": spec.license,
            "annotation_status": spec.annotation_status,
            "teacher_may_overwrite_source_label": False,
        }
        if path.suffix.lower() in IMAGE_EXTENSIONS:
            timestamps = [0]
        else:
            timestamps = _sample_times(
                _video_duration_ms(path), sample_interval_sec, max_samples_per_video
            )
        for index, timestamp_ms in enumerate(timestamps):
            sample_id = f"{spec.id}-{content_hash}-{index:04d}-{timestamp_ms:08d}"
            yield {
                "schema_version": "1.0-external-candidate",
                "sample_id": sample_id,
                "split": "development",
                "session_id": f"external-{spec.id}",
                "video_id": f"{path.stem}-{content_hash}",
                "media_path": str(path.resolve()),
                "frame_index": index,
                "timestamp_ms": timestamp_ms,
                "behavior_candidates": behavior_candidates_for_label(source_label),
                "source_label": source_label,
                "source_label_is_ground_truth": False,
                "teacher_policy": {
                    "proposal_only": True,
                    "human_review_required": True,
                    "may_write_ground_truth": False,
                },
                "camera": {
                    "camera_id": "external-public-dataset",
                    "view": "surveillance-like",
                    "distance": "unknown",
                    "occlusion": "unknown",
                    "lighting": "unknown",
                },
                "near_duplicate_group": f"{path.stem}-{content_hash}",
                "provenance": provenance,
                "review": {"status": "pending"},
                "notes": "External public dataset candidate; preserve official annotations separately.",
            }


def write_candidates(records: Iterable[dict], out_path: Path) -> int:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with out_path.open("w", encoding="utf-8") as handle:
        for record in records:
            if "ground_truth" in record:
                raise ValueError("external candidate must not contain ground_truth")
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
            count += 1
    return count


def _print_sources(registry: dict[str, SourceSpec], allow_research_only: bool) -> int:
    rows = []
    for spec in registry.values():
        if spec.research_only and not allow_research_only:
            status = "BLOCKED_BY_DEFAULT"
        elif spec.default_enabled:
            status = "RECOMMENDED"
        else:
            status = "OPTIONAL"
        rows.append(
            {
                "id": spec.id,
                "status": status,
                "license": spec.license,
                "domain": spec.domain,
                "labels": list(spec.labels),
                "size": spec.size_note,
            }
        )
    print(json.dumps(rows, ensure_ascii=False, indent=2))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--registry", type=Path, default=REGISTRY_PATH, help="Source registry JSON"
    )
    sub = parser.add_subparsers(dest="command", required=True)

    list_parser = sub.add_parser("list", help="List vetted real/security-camera sources")
    list_parser.add_argument("--allow-research-only", action="store_true")

    fetch_parser = sub.add_parser("fetch-sphar", help="Fetch a license-filtered SPHAR subset")
    fetch_parser.add_argument("--out-root", type=Path, default=DEFAULT_DATA_ROOT)
    fetch_parser.add_argument("--classes", nargs="+", default=list(SPHAR_DEFAULT_CLASSES))
    fetch_parser.add_argument("--limit-per-class", type=int, default=25)

    candidate_parser = sub.add_parser(
        "candidates", help="Create LocateAnything candidate JSONL from downloaded media"
    )
    candidate_parser.add_argument("--source", required=True)
    candidate_parser.add_argument("--input-root", required=True, type=Path)
    candidate_parser.add_argument("--out", required=True, type=Path)
    candidate_parser.add_argument("--sample-interval-sec", type=float, default=1.0)
    candidate_parser.add_argument("--max-samples-per-video", type=int, default=12)
    candidate_parser.add_argument("--allow-research-only", action="store_true")

    args = parser.parse_args(argv)
    registry = load_registry(args.registry)

    if args.command == "list":
        return _print_sources(registry, args.allow_research_only)

    if args.command == "fetch-sphar":
        spec = registry["sphar-permissive"]
        require_source_allowed(spec)
        result = fetch_sphar_subset(spec, args.out_root, args.classes, args.limit_per_class)
        print(json.dumps({"status": "DONE", "source": spec.id, **result}, ensure_ascii=False))
        return 0

    if args.command == "candidates":
        try:
            spec = registry[args.source]
        except KeyError as exc:
            raise SystemExit(f"Unknown source: {args.source}") from exc
        require_source_allowed(spec, args.allow_research_only)
        paths = media_files(args.input_root)
        records = build_candidate_records(
            paths,
            spec,
            sample_interval_sec=args.sample_interval_sec,
            max_samples_per_video=args.max_samples_per_video,
        )
        count = write_candidates(records, args.out)
        print(
            json.dumps(
                {
                    "status": "DONE",
                    "source": spec.id,
                    "media_files": len(paths),
                    "candidates_written": count,
                    "output": str(args.out),
                    "ground_truth_written": False,
                    "next_step": (
                        "run training/locateanything_teacher.py on a supported Linux GPU, "
                        "then human-review proposals before any training promotion"
                    ),
                },
                ensure_ascii=False,
            )
        )
        return 0

    raise AssertionError(args.command)


if __name__ == "__main__":
    raise SystemExit(main())

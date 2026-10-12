"""Run the official STGCN++/NTU60 checkpoint as an offline research candidate.

Uses MMAction2's implementation of the PySKL algorithm. Never maps a raw NTU
class to a production alert. No training, credentials, camera API, or uploads.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import time
from pathlib import Path
from urllib.request import urlopen

import numpy as np

from training.action_pose_bridge import ActionPoseClip, build_action_clip

PROFILE = Path(__file__).parent / "action_candidates" / "stgcnpp_ntu60.json"
MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024
MAX_INPUT_BYTES = 16 * 1024 * 1024


def digest_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def load_profile() -> dict:
    return json.loads(PROFILE.read_text(encoding="utf-8"))


def checkpoint_buffer(checkpoint: Path, profile: dict) -> io.BytesIO:
    with checkpoint.open("rb") as stream:
        content = stream.read(MAX_DOWNLOAD_BYTES + 1)
    if len(content) > MAX_DOWNLOAD_BYTES or hashlib.sha256(content).hexdigest() != profile["checkpoint"]["sha256"]:
        raise ValueError("checkpoint changed or failed integrity immediately before model loading")
    # torch reads the exact bytes that were hashed, even if the cache path is
    # replaced by another process after this read.
    return io.BytesIO(content)


def ensure_checkpoint(assets: Path, profile: dict, download: bool = False) -> Path:
    asset = profile["checkpoint"]
    path = assets / asset["filename"]
    if path.is_file():
        if digest_file(path) != asset["sha256"]:
            raise ValueError("checkpoint checksum mismatch; existing file was preserved")
        return path
    if not download:
        raise ValueError("checkpoint missing; first run --download-assets --assets <new local cache>")
    if not asset["url"].startswith("https://download.openmmlab.com/mmaction/"):
        raise ValueError("unapproved checkpoint publisher")
    assets.mkdir(parents=True, exist_ok=True)
    # Download to memory with a size ceiling, verify before creating the cache file.
    with urlopen(asset["url"], timeout=60) as response:
        content = response.read(MAX_DOWNLOAD_BYTES + 1)
    if len(content) > MAX_DOWNLOAD_BYTES or hashlib.sha256(content).hexdigest() != asset["sha256"]:
        raise ValueError("downloaded checkpoint size/checksum mismatch; no model file written")
    with path.open("xb") as stream:
        stream.write(content)
    return path


def describe_scores(scores: object, labels: list[str], top_k: int = 5) -> list[dict]:
    values = np.asarray(scores, dtype=np.float64)
    if values.shape != (len(labels),) or not np.all(np.isfinite(values)):
        raise ValueError("model returned an invalid class vector")
    if np.any(values < 0) or np.any(values > 1) or not np.isclose(values.sum(), 1.0, atol=1e-3):
        raise ValueError("expected MMAction2 probabilities, not logits or a malformed output")
    if not 1 <= top_k <= len(labels):
        raise ValueError("top_k out of range")
    order = np.argsort(-values, kind="stable")[:top_k]
    return [{"class_id": int(i), "label": labels[i], "score": float(values[i])} for i in order]


class MMActionSkeletonCandidate:
    def __init__(self, checkpoint: Path, profile: dict, device: str = "cpu", threads: int = 1):
        try:
            import torch
            from mmengine import Config
            from mmaction.apis import inference_recognizer, init_recognizer
            from mmaction.utils import register_all_modules
        except ImportError as exc:
            raise RuntimeError("MMAction2 runtime unavailable; use the isolated environment in docs/action-recognition-candidates.md") from exc
        if not 1 <= threads <= 8:
            raise ValueError("threads must be in 1..8")
        torch.set_num_threads(threads)
        register_all_modules(init_default_scope=True)
        config = Config(profile["config"])
        self.model = init_recognizer(config, checkpoint=None, device=device)
        # Do not let an older checkpoint loader disable PyTorch's safe mode.
        saved = torch.load(checkpoint_buffer(checkpoint, profile), map_location="cpu", weights_only=True)
        state = saved.get("state_dict") if isinstance(saved, dict) else None
        if not isinstance(state, dict):
            raise ValueError("checkpoint has no state_dict")
        self.model.load_state_dict(state, strict=True)
        self.model.eval()
        self.inference = inference_recognizer
        self.versions = {"torch": torch.__version__}
        for name in ("mmaction", "mmcv", "mmengine"):
            module = __import__(name)
            self.versions[name] = module.__version__

    def predict(self, clip: ActionPoseClip) -> np.ndarray:
        result = self.inference(self.model, clip.mmaction_input())
        return result.pred_score.detach().cpu().numpy()


def run_candidate(clip: ActionPoseClip, backend, profile: dict, top_k: int = 5) -> dict:
    started = time.perf_counter()
    predictions = describe_scores(backend.predict(clip), profile["labels"], top_k)
    elapsed = (time.perf_counter() - started) * 1000
    return {"status": "RESEARCH_INFERENCE", "candidate": profile["id"], "sample_id": clip.sample_id,
            "checkpoint_sha256": profile["checkpoint"]["sha256"], "layout": "coco17",
            "runtime_versions": backend.versions, "profile": profile["runtime_profile"],
            "inference_ms": elapsed, "quality": clip.quality, "top_predictions": predictions,
            "production_behavior": None, "alerts_enabled": False, "review_required": True,
            "not_ground_truth": True, "camera_accuracy_verified": False,
            "limitations": ["NTU60 is a closed-set lab-action classifier, not a validated CCTV event detector",
                            "punching/slapping other person is one combined NTU class; it cannot separate punches from slaps",
                            "no knife detection class; use the dedicated object detector",
                            "MediaPipe visibility is only a score proxy for the COCO17-trained model"]}


def main(argv: list[str] | None = None, backend_factory=MMActionSkeletonCandidate) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, help="dense tracked pose JSON or single-person extract_pose.py JSON")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--assets", type=Path, default=Path("work/action-models"))
    parser.add_argument("--download-assets", action="store_true", help="download the checksum-pinned official checkpoint only")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--threads", type=int, choices=range(1, 9), default=1)
    parser.add_argument("--top-k", type=int, choices=range(1, 61), default=5)
    args = parser.parse_args(argv)
    if args.input is None and not args.download_assets:
        parser.error("provide --input or --download-assets")
    if args.input is not None and args.out is None:
        parser.error("--out is required with --input")
    if args.out is not None and args.out.exists():
        parser.error("output already exists; use a new report file")
    profile = load_profile()
    try:
        # Refuse bad/sparse data before importing the heavyweight runtime or downloading.
        clip = None
        if args.input is not None:
            if args.input.stat().st_size > MAX_INPUT_BYTES:
                raise ValueError("pose JSON exceeds 16 MiB")
            clip = build_action_clip(json.loads(args.input.read_text(encoding="utf-8")))
        checkpoint = ensure_checkpoint(args.assets, profile, args.download_assets)
        if clip is None:
            print(json.dumps({"status": "ASSETS_CACHED", "candidate": profile["id"],
                              "checkpoint_sha256": profile["checkpoint"]["sha256"], "alerts_enabled": False}))
            return 0
        backend = backend_factory(checkpoint, profile, args.device, args.threads)
        result = run_candidate(clip, backend, profile, args.top_k)
    except (ValueError, OSError, RuntimeError) as exc:
        parser.error(str(exc))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    print(json.dumps({"status": result["status"], "candidate": result["candidate"],
                      "inference_ms": result["inference_ms"], "alerts_enabled": False}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

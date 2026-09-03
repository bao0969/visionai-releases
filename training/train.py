#!/usr/bin/env python
"""Opt-in training entry point; validates everything before invoking Ultralytics."""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
from pathlib import Path
from typing import Any

_IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


def _scalar_yaml(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.split("#", 1)[0].strip()
        if line and ":" in line and not line.startswith("-"):
            key, value = line.split(":", 1)
            if value.strip():
                values[key.strip()] = value.strip().strip("'\"")
    return values


def _not_trained(reason: str) -> dict[str, Any]:
    return {"status": "NOT TRAINED", "reason": reason}


def _typed_yaml(path: Path) -> dict[str, Any]:
    """Load framework options with their YAML scalar types preserved."""
    import yaml
    document = yaml.safe_load(path.read_text(encoding="utf-8"))
    if not isinstance(document, dict):
        raise ValueError(f"training config must be a mapping: {path}")
    return document


def validate_training_request(dataset: Path, config: Path) -> dict[str, Any]:
    dataset, config = Path(dataset), Path(config)
    if not dataset.is_file():
        return _not_trained(f"dataset config is missing: {dataset}")
    if not config.is_file():
        return _not_trained(f"training config is missing: {config}")
    try:
        data, settings = _scalar_yaml(dataset), _scalar_yaml(config)
    except (OSError, UnicodeError) as exc:
        return _not_trained(f"cannot read configuration: {exc}")
    if not {"path", "train", "val"}.issubset(data):
        return _not_trained("dataset config must define path, train, and val")
    root = Path(data["path"])
    if not root.is_absolute():
        root = (dataset.parent / root).resolve()
    for split in ("train", "val"):
        image_dir = root / data[split]
        images = sorted(p for p in image_dir.rglob("*") if p.suffix.lower() in _IMAGE_SUFFIXES) if image_dir.is_dir() else []
        if not images:
            return _not_trained(f"{split} split has no images: {image_dir}")
        label_dir = Path(str(image_dir).replace(f"images{os.sep}", f"labels{os.sep}"))
        missing = [p.name for p in images if not (label_dir / f"{p.stem}.txt").is_file()]
        if missing:
            return _not_trained(f"{split} split has images without labels: {', '.join(missing[:3])}")
    model = Path(settings.get("model", ""))
    if not model.is_absolute():
        model = (config.parent / model).resolve()
    if not model.is_file():
        return _not_trained(f"local base checkpoint is missing (downloads are disabled): {model}")
    if importlib.util.find_spec("ultralytics") is None:
        return _not_trained("dependency missing: ultralytics")
    device = settings.get("device", "cpu").lower()
    if device != "cpu":
        if importlib.util.find_spec("torch") is None:
            return _not_trained("dependency missing: torch")
        import torch
        if not torch.cuda.is_available():
            return _not_trained(f"requested device {device} is unavailable")
    return {"status": "READY", "dataset": str(dataset), "config": str(config), "model": str(model)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=Path(__file__).with_name("dataset.yaml"))
    parser.add_argument("--config", type=Path, default=Path(__file__).parent / "configs" / "person-baseline.yaml")
    parser.add_argument("--run", action="store_true", help="Actually train after validation; never implied")
    args = parser.parse_args(argv)
    result = validate_training_request(args.dataset, args.config)
    if result["status"] != "READY":
        print(json.dumps(result))
        return 2
    if not args.run:
        print(json.dumps({**result, "status": "NOT TRAINED", "reason": "validation only; pass --run to train"}))
        return 2
    from ultralytics import YOLO
    settings = _typed_yaml(args.config)
    model = YOLO(result["model"])
    options = {k: v for k, v in settings.items() if k not in {"model", "status"}}
    model.train(data=str(args.dataset), **options)
    print(json.dumps({"status": "TRAINED", "note": "framework run completed; evaluate artifacts separately"}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

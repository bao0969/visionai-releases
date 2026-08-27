#!/usr/bin/env python
"""Opt-in ONNX export from an existing local checkpoint."""
from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path
from typing import Any


def validate_export_request(checkpoint: Path, output: Path) -> dict[str, Any]:
    checkpoint, output = Path(checkpoint), Path(output)
    if not checkpoint.is_file():
        return {"status": "NOT EXPORTED", "reason": f"checkpoint is missing: {checkpoint}"}
    if checkpoint.suffix.lower() != ".pt":
        return {"status": "NOT EXPORTED", "reason": "checkpoint must be a .pt file"}
    if output.suffix.lower() != ".onnx":
        return {"status": "NOT EXPORTED", "reason": "output must be an .onnx file"}
    if importlib.util.find_spec("ultralytics") is None:
        return {"status": "NOT EXPORTED", "reason": "dependency missing: ultralytics"}
    return {"status": "READY", "checkpoint": str(checkpoint), "output": str(output)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--run", action="store_true", help="Actually export; never implied")
    args = parser.parse_args(argv)
    result = validate_export_request(args.checkpoint, args.output)
    if result["status"] != "READY":
        print(json.dumps(result))
        return 2
    if not args.run:
        print(json.dumps({**result, "status": "NOT EXPORTED", "reason": "validation only; pass --run to export"}))
        return 2
    from ultralytics import YOLO
    args.output.parent.mkdir(parents=True, exist_ok=True)
    generated = Path(YOLO(str(args.checkpoint)).export(format="onnx", dynamic=True, simplify=False))
    generated.replace(args.output)
    print(json.dumps({"status": "EXPORTED", "output": str(args.output)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

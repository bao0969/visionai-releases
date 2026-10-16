#!/usr/bin/env python
"""Export a knife checkpoint to the exact ONNX shape the knife worker loads.

app/knife-worker.ts feeds [1, 3, 512, 512] float32 and hands the first output to
decodeDetections(), which expects [1, 4 + classes, N] with already-sigmoided
class scores and no NMS. knife-v1 produces [1, 5, 5376]. This script exports
with those settings, refuses anything else, and writes the manifest entry
(sha256, bytes) that public/models/manifest.json needs if the model is promoted.

    python training/export_knife_onnx.py --checkpoint runs/knife-v2/train/weights/best.pt \
        --output runs/knife-v2/knife-v2.onnx --threshold 0.45 \
        --manifest-out runs/knife-v2/manifest-knife-entry.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
from pathlib import Path

INPUT_SIZE = 512
OPSET = 17  # well inside what onnxruntime-web 1.27+ supports on the wasm provider


def expected_points(size: int, strides=(8, 16, 32)) -> int:
    return sum((size // s) ** 2 for s in strides)


def verify(path: Path, size: int = INPUT_SIZE) -> dict:
    import numpy as np
    import onnxruntime as ort
    session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    inputs = session.get_inputs()
    problems = []
    if len(inputs) != 1 or list(inputs[0].shape) != [1, 3, size, size]:
        problems.append(f"input must be [1,3,{size},{size}], got {[i.shape for i in inputs]}")
    result = session.run(None, {inputs[0].name: np.zeros((1, 3, size, size), dtype=np.float32)})[0]
    want = [1, 5, expected_points(size)]
    if list(result.shape) != want:
        problems.append(f"output must be {want} (one class, no NMS), got {list(result.shape)}")
    scores = result[0, 4]
    if scores.min() < 0 or scores.max() > 1:
        problems.append("class scores are not in [0,1] - decodeDetections expects sigmoided scores")
    return {"input": inputs[0].shape, "output": list(result.shape), "problems": problems}


def manifest_entry(path: Path, threshold: float, size: int = INPUT_SIZE) -> dict:
    data = path.read_bytes()
    return {
        "url": "/models/knife/model.onnx",
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "externalData": [],
        "classes": ["Dao"],
        "threshold": threshold,
        "inputSize": size,
        "published": True,
        "inputShape": [1, 3, size, size],
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--threshold", type=float, default=0.45)
    parser.add_argument("--manifest-out", type=Path, default=None)
    parser.add_argument("--input-size", type=int, default=INPUT_SIZE,
                        help="square model input; the dashboard reads it from the manifest's inputSize")
    args = parser.parse_args(argv)
    if args.input_size <= 0 or args.input_size % 32:
        print(json.dumps({"status": "NOT EXPORTED", "reason": "input size must be a positive multiple of 32"}))
        return 2
    if not args.checkpoint.is_file():
        print(json.dumps({"status": "NOT EXPORTED", "reason": f"checkpoint missing: {args.checkpoint}"}))
        return 2
    from ultralytics import YOLO
    model = YOLO(str(args.checkpoint))
    names = model.names if isinstance(model.names, dict) else dict(enumerate(model.names))
    if len(names) != 1:
        print(json.dumps({"status": "NOT EXPORTED", "reason": f"expected one class, got {names}"}))
        return 2
    generated = Path(model.export(format="onnx", imgsz=args.input_size, dynamic=False, simplify=True,
                                  opset=OPSET, nms=False, half=False, batch=1))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(generated, args.output)
    check = verify(args.output, args.input_size)
    if check["problems"]:
        print(json.dumps({"status": "NOT EXPORTED", **check}))
        return 2
    entry = manifest_entry(args.output, args.threshold, args.input_size)
    if args.manifest_out:
        args.manifest_out.write_text(json.dumps({"knife": entry}, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"status": "EXPORTED", "output": str(args.output), **check, "manifest_entry": entry}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())

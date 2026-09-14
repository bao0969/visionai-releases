#!/usr/bin/env python
"""Export the lightweight temporal logistic-regression checkpoint to ONNX.

Input is a precomputed feature vector [mean, std, mean_abs_delta]. This exporter
does not promote the model into production; it only creates a portable candidate
artifact for later runtime integration and target-camera validation.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np


def export_checkpoint(checkpoint: Path, output: Path) -> dict:
    import onnx
    from onnx import TensorProto, helper, numpy_helper

    model = json.loads(checkpoint.read_text(encoding="utf-8"))
    W = np.asarray(model["W"], dtype=np.float32)
    b = np.asarray(model["b"], dtype=np.float32)
    mu = np.asarray(model["mu"], dtype=np.float32)
    sigma = np.asarray(model["sigma"], dtype=np.float32)
    if W.ndim != 2 or mu.shape != (W.shape[0],) or sigma.shape != (W.shape[0],):
        raise ValueError("invalid checkpoint feature dimensions")
    if b.shape != (W.shape[1],):
        raise ValueError("invalid checkpoint class dimensions")

    feature_dim, class_count = W.shape
    inp = helper.make_tensor_value_info("features", TensorProto.FLOAT, [None, feature_dim])
    out = helper.make_tensor_value_info("probabilities", TensorProto.FLOAT, [None, class_count])
    graph = helper.make_graph(
        [
            helper.make_node("Sub", ["features", "mu"], ["centered"]),
            helper.make_node("Div", ["centered", "sigma"], ["normalized"]),
            helper.make_node("MatMul", ["normalized", "W"], ["linear"]),
            helper.make_node("Add", ["linear", "b"], ["logits"]),
            helper.make_node("Softmax", ["logits"], ["probabilities"], axis=1),
        ],
        "visionai_temporal_lr",
        [inp],
        [out],
        initializer=[
            numpy_helper.from_array(mu, "mu"),
            numpy_helper.from_array(sigma, "sigma"),
            numpy_helper.from_array(W, "W"),
            numpy_helper.from_array(b, "b"),
        ],
    )
    exported = helper.make_model(
        graph,
        producer_name="VisionAI",
        opset_imports=[helper.make_opsetid("", 17)],
    )
    exported.ir_version = min(exported.ir_version, 10)
    onnx.checker.check_model(exported)
    output.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(exported, output)
    return {
        "status": "EXPORTED_CANDIDATE",
        "output": str(output),
        "feature_dim": feature_dim,
        "classes": model.get("classes", []),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(export_checkpoint(args.checkpoint, args.output)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

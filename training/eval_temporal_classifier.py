"""Run the trained temporal logistic-regression classifier over a split's
real sequences and emit a benchmark.py-compatible JSONL (sample_id,
session_key, split, ground_truth, predictions, conditions), then call
benchmark_file() to produce reports/model-evaluation*.{json,md}.

This script evaluates the CANDIDATE pose-based classifier only. There is no
prior VisionAI production behavior classifier trained on real external data
to compare against (the existing production pipeline is heuristic-based,
not a trained model over this taxonomy) -- see reports/baseline-before.md
for the explicit "NOT BENCHMARKED" note this produces for the "before"
side, so BEFORE/AFTER promotion claims stay honest.

Usage:
    python training/eval_temporal_classifier.py \
        --sequences datasets/prepared/pose/sequences.jsonl \
        --split-manifest datasets/prepared/pose/split_manifest.json \
        --checkpoint training/checkpoints/temporal_lr_v1.json \
        --split test \
        --out-jsonl datasets/prepared/pose/test_predictions.jsonl \
        --report-dir reports
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from train_temporal_classifier import featurize, predict
from benchmark import benchmark_file


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--sequences", required=True, type=Path)
    parser.add_argument("--split-manifest", required=True, type=Path)
    parser.add_argument("--checkpoint", required=True, type=Path)
    parser.add_argument("--split", default="test")
    parser.add_argument("--out-jsonl", required=True, type=Path)
    parser.add_argument("--report-dir", required=True, type=Path)
    args = parser.parse_args()

    if not args.checkpoint.exists():
        print(json.dumps({"status": "NOT BENCHMARKED", "reason": "no trained checkpoint"}))
        return

    model = json.loads(args.checkpoint.read_text(encoding="utf-8"))
    classes = model["classes"]

    split_meta_path = args.split_manifest.parent / args.split / "metadata.json"
    if not split_meta_path.exists():
        print(json.dumps({"status": "NOT BENCHMARKED", "reason": f"no {args.split} split metadata"}))
        return
    split_doc = json.loads(split_meta_path.read_text(encoding="utf-8"))
    split_ids = {s["sample_id"]: s for s in split_doc.get("samples", [])}
    if not split_ids:
        print(json.dumps({"status": "NOT BENCHMARKED", "reason": f"{args.split} split is empty"}))
        return

    sequences = [json.loads(l) for l in args.sequences.read_text(encoding="utf-8").splitlines() if l.strip()]
    eval_seqs = [s for s in sequences if s["sample_id"] in split_ids and s["visionai_label"] in classes]
    if not eval_seqs:
        print(json.dumps({"status": "NOT BENCHMARKED", "reason": f"no sequences from {args.split} split with known classes"}))
        return

    args.out_jsonl.parent.mkdir(parents=True, exist_ok=True)
    with args.out_jsonl.open("w", encoding="utf-8") as f:
        for seq in eval_seqs:
            X = featurize(seq).reshape(1, -1)
            probs = predict(model, X)[0]
            meta = split_ids[seq["sample_id"]]
            rec = {
                "sample_id": seq["sequence_id"],
                "session_key": meta.get("person_id") or meta.get("session_id") or seq["sample_id"],
                "split": args.split,
                "ground_truth": [seq["visionai_label"]],
                "predictions": [{"label": c, "score": round(float(p), 4)} for c, p in zip(classes, probs)],
                "conditions": {},
            }
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    result = benchmark_file(args.out_jsonl, args.report_dir)
    print(json.dumps({"status": result["status"], "sample_count": result.get("sample_count"), "report_dir": str(args.report_dir)}))


if __name__ == "__main__":
    main()

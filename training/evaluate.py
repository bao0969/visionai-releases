"""Command-line entry point for offline model evaluation."""

from __future__ import annotations

import argparse
import json

from .benchmark import benchmark_file


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate labeled prediction JSONL")
    parser.add_argument("--input", required=True, help="Ground-truth and predictions JSONL")
    parser.add_argument("--output-dir", default="reports", help="Report destination")
    args = parser.parse_args()
    result = benchmark_file(args.input, args.output_dir)
    print(json.dumps({"status": result["status"], "output_dir": args.output_dir}))
    return 0 if result["status"] == "BENCHMARKED" else 2


if __name__ == "__main__":
    raise SystemExit(main())

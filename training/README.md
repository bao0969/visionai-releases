# Offline model benchmark

Run:

```bash
python -m training.evaluate --input path/to/evaluation.jsonl --output-dir reports
```

Each JSONL line is one independently labeled sample:

```json
{"sample_id":"frame-001","session_key":"camera1-20260827","split":"test","ground_truth":["phone"],"predictions":[{"label":"phone","score":0.82}],"conditions":{"lighting":"night","distance":"near","position":"center","occluded":false}}
```

Required fields are `sample_id`, `session_key`, `split` (`train`, `val`, or `test`), `ground_truth` (class labels present), `predictions` (`label` and score in `[0,1]`), and `conditions`. Supported condition values are day/night, near/medium/far, center/edge, and boolean occluded. A session key appearing in more than one split is leakage and invalidates the benchmark.

The sweep evaluates thresholds 0.10 through 0.90 and writes per-class TP, FP, FN, precision, recall, and F1 plus condition slices to `model-evaluation.json`; a compact table is written to `model-evaluation.md`. Missing, empty, malformed, leaked, or classless input produces `NOT BENCHMARKED` with no fabricated metrics and CLI exit code 2.

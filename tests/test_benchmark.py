import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from training.benchmark import benchmark_file


class BenchmarkTests(unittest.TestCase):
    def write_jsonl(self, directory, records):
        path = Path(directory) / "input.jsonl"
        path.write_text("".join(json.dumps(r) + "\n" for r in records), encoding="utf-8")
        return path

    def test_missing_input_is_not_benchmarked_without_fake_metrics(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = benchmark_file(Path(tmp) / "missing.jsonl")
        self.assertEqual(result["status"], "NOT BENCHMARKED")
        self.assertEqual(result["reason"], "input file is missing")
        self.assertNotIn("metrics", result)

    def test_empty_input_is_not_benchmarked(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = self.write_jsonl(tmp, [])
            result = benchmark_file(path)
        self.assertEqual(result["status"], "NOT BENCHMARKED")
        self.assertNotIn("metrics", result)

    def test_computes_class_metrics_sweep_and_condition_slices(self):
        records = [
            {"sample_id": "1", "session_key": "s1", "split": "test",
             "ground_truth": ["phone"], "predictions": [{"label": "phone", "score": .8}],
             "conditions": {"lighting": "day", "distance": "near", "position": "center", "occluded": False}},
            {"sample_id": "2", "session_key": "s2", "split": "test",
             "ground_truth": ["phone"], "predictions": [{"label": "phone", "score": .4}],
             "conditions": {"lighting": "night", "distance": "far", "position": "edge", "occluded": True}},
            {"sample_id": "3", "session_key": "s3", "split": "test",
             "ground_truth": [], "predictions": [{"label": "phone", "score": .6}],
             "conditions": {"lighting": "day", "distance": "medium", "position": "center", "occluded": False}},
        ]
        with tempfile.TemporaryDirectory() as tmp:
            result = benchmark_file(self.write_jsonl(tmp, records))
        self.assertEqual(result["status"], "BENCHMARKED")
        self.assertEqual(result["thresholds"], [i / 10 for i in range(1, 10)])
        at_05 = result["sweep"]["0.50"]["per_class"]["phone"]
        self.assertEqual((at_05["tp"], at_05["fp"], at_05["fn"]), (1, 1, 1))
        self.assertEqual(at_05["precision"], .5)
        self.assertEqual(at_05["recall"], .5)
        self.assertIn("lighting=night", result["sweep"]["0.50"]["slices"])
        self.assertIn("occluded=true", result["sweep"]["0.50"]["slices"])

    def test_rejects_session_leakage_between_splits(self):
        records = [
            {"sample_id": "1", "session_key": "same", "split": "train", "ground_truth": [], "predictions": [], "conditions": {}},
            {"sample_id": "2", "session_key": "same", "split": "test", "ground_truth": [], "predictions": [], "conditions": {}},
        ]
        with tempfile.TemporaryDirectory() as tmp:
            result = benchmark_file(self.write_jsonl(tmp, records))
        self.assertEqual(result["status"], "NOT BENCHMARKED")
        self.assertEqual(result["reason"], "session leakage detected")
        self.assertEqual(result["leakage"][0]["session_key"], "same")
        self.assertNotIn("metrics", result)

    def test_rejects_invalid_schema(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = benchmark_file(self.write_jsonl(tmp, [{"sample_id": "1"}]))
        self.assertEqual(result["status"], "NOT BENCHMARKED")
        self.assertIn("schema", result["reason"])
        self.assertNotIn("metrics", result)

    def test_writes_json_and_markdown_reports(self):
        record = {"sample_id": "1", "session_key": "s1", "split": "test", "ground_truth": ["phone"],
                  "predictions": [{"label": "phone", "score": .9}], "conditions": {"lighting": "day"}}
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "reports"
            result = benchmark_file(self.write_jsonl(tmp, [record]), out)
            saved = json.loads((out / "model-evaluation.json").read_text(encoding="utf-8"))
            markdown = (out / "model-evaluation.md").read_text(encoding="utf-8")
        self.assertEqual(saved, result)
        self.assertIn("# Model Evaluation", markdown)
        self.assertIn("BENCHMARKED", markdown)

    def test_cli_writes_not_benchmarked_reports_for_missing_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "reports"
            completed = subprocess.run(
                [sys.executable, "-m", "training.evaluate", "--input", str(Path(tmp) / "missing.jsonl"),
                 "--output-dir", str(output)],
                cwd=Path(__file__).parents[1], capture_output=True, text=True,
            )
            saved = json.loads((output / "model-evaluation.json").read_text(encoding="utf-8"))
        self.assertEqual(completed.returncode, 2)
        self.assertEqual(saved["status"], "NOT BENCHMARKED")
        self.assertNotIn("metrics", saved)


if __name__ == "__main__":
    unittest.main()

"""Capture must keep boxes the production threshold accepts before evaluation."""
from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from training import capture_predictions as capture  # noqa: E402


class CaptureThresholdTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.samples = self.root / "samples.jsonl"
        self.output = self.root / "predictions.jsonl"
        self.manifest = self.root / "model-manifest.json"
        self.samples.write_text(json.dumps({
            "sample_id": "knife-1", "behavior": "knife", "review": {"status": "approved"},
            "ground_truth": [{"label": "knife", "bbox": [10, 10, 30, 80]}],
        }) + "\n", encoding="utf-8")

    def arguments(self, *extra):
        return ["--manifest", str(self.samples), "--out", str(self.output), *extra]

    @staticmethod
    def detector(records, _model, confidence):
        # A detection between v2's threshold and v1's old cutoff disappears if
        # main still passes the old default, even if a later sweep asks for 0.20.
        for record in records:
            record["prediction"] = ([{
                "label": "knife", "bbox": [10, 10, 30, 80], "confidence": 0.30,
            }] if confidence <= 0.30 else [])
            record["prediction_status"] = "ran"
        return records

    def run_capture(self, *extra):
        with patch.object(capture, "_run_knife_model", side_effect=self.detector) as detector:
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(capture.main(self.arguments(*extra)), 0)
        return detector, json.loads(self.output.read_text(encoding="utf-8"))

    def test_default_keeps_a_box_accepted_by_shipped_knife_v2(self):
        shipped = json.loads(capture.MODEL_MANIFEST.read_text(encoding="utf-8"))["knife"]["threshold"]
        detector, result = self.run_capture()
        self.assertEqual(detector.call_args.args[2], shipped)
        self.assertEqual(result["prediction"][0]["confidence"], 0.30)
        self.assertEqual(result["ground_truth"][0]["bbox"], [10, 10, 30, 80])

    def test_custom_manifest_controls_capture(self):
        self.manifest.write_text(json.dumps({"knife": {"threshold": 0.25}}), encoding="utf-8")
        detector, result = self.run_capture("--model-manifest", str(self.manifest))
        self.assertEqual(detector.call_args.args[2], 0.25)
        self.assertEqual(len(result["prediction"]), 1)

    def test_explicit_legacy_threshold_works_without_manifest(self):
        detector, result = self.run_capture(
            "--model-manifest", str(self.manifest), "--confidence", "0.45",
        )
        self.assertEqual(detector.call_args.args[2], 0.45)
        self.assertEqual(result["prediction"], [])
        self.assertEqual(result["prediction_status"], "ran")

    def test_missing_manifest_stops_before_inference_and_output(self):
        with patch.object(capture, "_run_knife_model") as detector:
            with contextlib.redirect_stderr(io.StringIO()) as error:
                with self.assertRaises(SystemExit) as exited:
                    capture.main(self.arguments("--model-manifest", str(self.manifest)))
        self.assertEqual(exited.exception.code, 2)
        self.assertIn("provide --confidence explicitly", error.getvalue())
        detector.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_malformed_manifest_has_no_silent_legacy_fallback(self):
        for content in ('{', '[]', '{"phone": {}}', '{"knife": {"threshold": "0.20"}}',
                        '{"knife": {"threshold": true}}', '{"knife": {"threshold": 1.2}}'):
            with self.subTest(content=content):
                self.manifest.write_text(content, encoding="utf-8")
                with self.assertRaises(ValueError):
                    capture.capture_confidence(None, self.manifest)

    def test_invalid_overrides_are_rejected(self):
        for value in (0, 1, -0.2, float("nan"), float("inf"), True):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    capture.capture_confidence(value, self.manifest)


if __name__ == "__main__":
    unittest.main()

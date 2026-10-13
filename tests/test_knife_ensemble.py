import unittest
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

from training import evaluate_knife_candidates as parity
from training import evaluate_knife_ensemble as evaluator
from training.evaluate_knife_ensemble import CocoKnifeView, choose_threshold, digest, fuse, research_checks, score


class KnifeEnsembleTests(unittest.TestCase):
    def test_test_lock_rejects_different_dataset_before_loading_models_or_writing_cache(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "split_manifest.json").write_text(json.dumps({"records": []}))
            primary, auxiliary = root / "primary.onnx", root / "auxiliary.onnx"
            primary.write_bytes(b"must not load")
            auxiliary.write_bytes(b"must not load either")
            lock = {"split": "val", "eligible_for_research_test": True,
                    "key": {"models": {"baseline": digest(primary), "coco": digest(auxiliary)},
                            "evaluator_sha256": digest(Path(evaluator.__file__)),
                            "parity_sha256": digest(Path(parity.__file__)),
                            "dataset_manifest_sha256": "another dataset"}}
            locked = root / "val.json"
            locked.write_text(json.dumps(lock))
            result = subprocess.run([sys.executable, "-m", "training.evaluate_knife_ensemble",
                "--dataset", str(root), "--split", "test", "--val-report", str(locked),
                "--baseline-model", str(primary), "--coco-model", str(auxiliary),
                "--out", str(root / "out.json"), "--cache", str(root / "cache.json")],
                cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 2)
            self.assertIn("dataset provenance changed", result.stderr)
            self.assertFalse((root / "out.json").exists())
            self.assertFalse((root / "cache.json").exists())

    def test_phone_score_cannot_become_knife_score(self):
        raw = np.zeros((1, 84, 2), dtype=np.float32)
        raw[:, :4, :] = 12
        raw[:, 4 + 67, :] = 0.99  # phone
        raw[:, 4 + 43, :] = 0.15  # knife

        class Session:
            def run(self, names, inputs):
                return [raw]

        selected = CocoKnifeView(Session()).run(None, {})[0]
        self.assertEqual(selected.shape, (1, 5, 2))
        np.testing.assert_array_equal(selected[:, :4, :], raw[:, :4, :])
        np.testing.assert_array_equal(selected[:, 4, :], raw[:, 47, :])
        self.assertLess(float(selected[:, 4, :].max()), 0.2)

    def test_single_class_auxiliary_cannot_silently_use_wrong_channel(self):
        class Session:
            def run(self, names, inputs):
                return [np.zeros((1, 5, 2), dtype=np.float32)]

        with self.assertRaisesRegex(ValueError, "80|84"):
            CocoKnifeView(Session()).run(None, {})

    def test_higher_uncalibrated_auxiliary_score_never_replaces_baseline(self):
        primary = [([0, 0, 20, 20], 0.21)]
        self.assertEqual(fuse(primary, [([1, 1, 19, 19], 0.99)], 0.2), primary)
        additional = ([40, 40, 60, 60], 0.4)
        self.assertEqual(fuse(primary, [additional], 0.3), primary + [additional])

    def test_no_matching_false_alarm_threshold_disables_auxiliary(self):
        negative = {"kind": "web", "negative_objects": ["smartphone"], "truth": [], "areas": [],
                    "baseline_predictions": [], "auxiliary_predictions": [([0, 0, 20, 20], 0.99)]}
        self.assertIsNone(choose_threshold([negative]))
        self.assertEqual(score([negative], None)["negative_images_with_false_knife"]["count"], 0)

    def test_non_regression_bar_preserves_perfect_slice_and_requires_new_knife(self):
        samples = [
            {"kind": "web", "negative_objects": [], "truth": [[0, 0, 20, 20]], "areas": [0.1],
             "baseline_predictions": [([0, 0, 20, 20], 0.3)], "auxiliary_predictions": []},
            {"kind": "open_images", "negative_objects": [], "truth": [[40, 40, 60, 60]], "areas": [0.1],
             "baseline_predictions": [], "auxiliary_predictions": [([40, 40, 60, 60], 0.6)]},
            {"kind": "web", "negative_objects": [], "truth": [], "areas": [],
             "baseline_predictions": [], "auxiliary_predictions": []},
        ]
        baseline, ensemble = score(samples, None), score(samples, 0.2)
        self.assertTrue(all(research_checks(baseline, ensemble).values()))
        self.assertFalse(research_checks(baseline, baseline)["overall_positive_image_recall_improves"])
        self.assertEqual(ensemble["by_kind"]["web"]["found_rate"], 1.0)

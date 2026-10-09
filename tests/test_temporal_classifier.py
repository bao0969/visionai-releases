"""train_temporal_classifier trains on real splits and refuses leaked ones."""
from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
import unittest.mock
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from training import train_temporal_classifier  # noqa: E402


def sequence(sample_id: str, label: str, offset: float) -> dict:
    # 4 frames x 132 values; the two labels differ by a constant offset.
    return {"sample_id": sample_id, "visionai_label": label,
            "keypoints": [[offset + 0.01 * t + 0.001 * k for k in range(132)] for t in range(4)]}


class TemporalClassifierTests(unittest.TestCase):
    def run_main(self, splits: dict[str, list[str]]) -> dict:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sequences = [sequence(f"{label}-{i}", label, 0.0 if label == "sitting" else 1.0)
                         for label in ("sitting", "standing") for i in range(6)]
            (root / "sequences.jsonl").write_text("\n".join(json.dumps(s) for s in sequences), encoding="utf-8")
            (root / "split_manifest.json").write_text("{}", encoding="utf-8")
            for split, ids in splits.items():
                (root / split).mkdir()
                (root / split / "metadata.json").write_text(
                    json.dumps({"samples": [{"sample_id": i} for i in ids]}), encoding="utf-8")
            out = io.StringIO()
            argv = ["train", "--sequences", str(root / "sequences.jsonl"),
                    "--split-manifest", str(root / "split_manifest.json"), "--out", str(root / "model.json"),
                    "--epochs", "50"]
            with contextlib.redirect_stdout(out), unittest.mock.patch.object(sys, "argv", argv):
                train_temporal_classifier.main()
            return json.loads(out.getvalue())

    def test_disjoint_splits_train(self):
        ids = lambda r: [f"{label}-{i}" for label in ("sitting", "standing") for i in r]  # noqa: E731
        result = self.run_main({"train": ids(range(0, 4)), "val": ids([4]), "test": ids([5])})
        self.assertEqual(result["status"], "TRAINED")
        self.assertEqual(result["test_accuracy"], 1.0)

    def test_a_sample_in_two_splits_is_not_trained(self):
        ids = lambda r: [f"{label}-{i}" for label in ("sitting", "standing") for i in r]  # noqa: E731
        result = self.run_main({"train": ids(range(0, 5)), "val": ids([4]), "test": ids([5])})
        self.assertEqual(result["status"], "NOT TRAINED")
        self.assertIn("more than one split", result["reason"])


if __name__ == "__main__":
    unittest.main()

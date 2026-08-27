import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))

from training.train import validate_training_request
from training.export_onnx import validate_export_request


class TrainingValidationTests(unittest.TestCase):
    def test_missing_dataset_returns_not_trained_without_importing_framework(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = validate_training_request(Path(tmp) / "dataset.yaml", Path(tmp) / "config.yaml")
        self.assertEqual(result["status"], "NOT TRAINED")
        self.assertIn("dataset", result["reason"])
        self.assertNotIn("metrics", result)

    def test_empty_yolo_splits_are_not_trained(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for split in ("train", "val"):
                (root / "images" / split).mkdir(parents=True)
                (root / "labels" / split).mkdir(parents=True)
            (root / "dataset.yaml").write_text(
                f"path: {root.as_posix()}\ntrain: images/train\nval: images/val\nnames:\n  0: person\n",
                encoding="utf-8",
            )
            (root / "config.yaml").write_text("model: yolov8n.pt\nepochs: 10\n", encoding="utf-8")
            result = validate_training_request(root / "dataset.yaml", root / "config.yaml")
        self.assertEqual(result["status"], "NOT TRAINED")
        self.assertIn("no images", result["reason"])

    def test_cli_missing_data_exits_nonzero_and_says_not_trained(self):
        completed = subprocess.run(
            [sys.executable, "-m", "training.train", "--dataset", "missing.yaml", "--config", "missing-config.yaml"],
            cwd=REPO_ROOT, capture_output=True, text=True,
        )
        self.assertEqual(completed.returncode, 2)
        self.assertIn("NOT TRAINED", completed.stdout)

    def test_missing_checkpoint_is_not_exported(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = validate_export_request(Path(tmp) / "missing.pt", Path(tmp) / "model.onnx")
        self.assertEqual(result["status"], "NOT EXPORTED")
        self.assertNotIn("metrics", result)

    def test_export_cli_missing_checkpoint_exits_nonzero(self):
        completed = subprocess.run(
            [sys.executable, "-m", "training.export_onnx", "--checkpoint", "missing.pt", "--output", "model.onnx"],
            cwd=REPO_ROOT, capture_output=True, text=True,
        )
        self.assertEqual(completed.returncode, 2)
        self.assertIn("NOT EXPORTED", completed.stdout)

    def test_configs_document_semantics_preserving_augmentation(self):
        dataset = (REPO_ROOT / "training" / "dataset.yaml").read_text(encoding="utf-8")
        config = (REPO_ROOT / "training" / "configs" / "person-baseline.yaml").read_text(encoding="utf-8")
        self.assertIn("person", dataset)
        self.assertIn("fliplr: 0.5", config)
        self.assertIn("flipud: 0.0", config)
        self.assertIn("degrees: 0.0", config)
        self.assertIn("NOT TRAINED", config)


if __name__ == "__main__":
    unittest.main()

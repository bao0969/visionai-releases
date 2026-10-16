import json
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path

from training.export_knife_onnx import expected_points, main, manifest_entry


class ExportKnifeOnnxTests(unittest.TestCase):
    def test_rejects_input_size_the_strides_cannot_tile(self):
        out = StringIO()
        with redirect_stdout(out):
            code = main(["--checkpoint", __file__, "--output", "unused.onnx", "--input-size", "600"])
        self.assertEqual(code, 2)
        self.assertIn("multiple of 32", json.loads(out.getvalue())["reason"])

    def test_manifest_records_the_exported_input_size(self):
        path = Path(__file__)
        entry = manifest_entry(path, 0.2, 640)
        self.assertEqual(entry["inputSize"], 640)
        self.assertEqual(entry["inputShape"], [1, 3, 640, 640])
        self.assertEqual(manifest_entry(path, 0.2)["inputSize"], 512)

    def test_expected_points_match_yolo_strides(self):
        self.assertEqual(expected_points(512), 5376)
        self.assertEqual(expected_points(640), 8400)


if __name__ == "__main__":
    unittest.main()

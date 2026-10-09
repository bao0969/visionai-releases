"""The knife evaluator compares against the threshold production really runs."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from training.evaluate_knife_candidates import (  # noqa: E402
    LEGACY_PRODUCTION_THRESHOLD, MANIFEST, production_threshold,
)


class ProductionThresholdTests(unittest.TestCase):
    def test_reads_the_shipped_manifest(self):
        shipped = json.loads(MANIFEST.read_text(encoding="utf-8"))["knife"]["threshold"]
        self.assertEqual(production_threshold(), shipped)
        self.assertNotEqual(shipped, LEGACY_PRODUCTION_THRESHOLD, "knife-v2 ships below knife-v1's 0.45")

    def test_falls_back_only_when_the_manifest_cannot_answer(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "manifest.json"
            self.assertEqual(production_threshold(path), LEGACY_PRODUCTION_THRESHOLD)
            path.write_text(json.dumps({"knife": {"threshold": 0.3}}), encoding="utf-8")
            self.assertEqual(production_threshold(path), 0.3)
            for broken in ({"knife": {"threshold": "0.3"}}, {"knife": {"threshold": 1.5}}, {"phone": {}}, []):
                path.write_text(json.dumps(broken), encoding="utf-8")
                self.assertEqual(production_threshold(path), LEGACY_PRODUCTION_THRESHOLD, broken)


if __name__ == "__main__":
    unittest.main()

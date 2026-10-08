"""scripts/emulate-csi-reports.py must compute what the firmware computes.

The engine is scored on public recordings through this emulator, so a drift
from firmware/esp32c6-csi-arduino (trusted pairs, 150/300 ms lags, the
four-lag staleness rule, 200 ms reports) would make every benchmark number
describe a detector that does not exist.
"""
from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path

import numpy as np

_spec = importlib.util.spec_from_file_location(
    "emulate_csi_reports", Path(__file__).resolve().parents[1] / "scripts" / "emulate-csi-reports.py")
emulate_csi_reports = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(emulate_csi_reports)


class EmulatorTests(unittest.TestCase):
    def test_he20_keeps_only_the_trusted_pairs(self):
        pairs = emulate_csi_reports.trusted_pairs(256)
        self.assertEqual(len(pairs), 121 + 66)
        self.assertEqual((pairs.min(), pairs.max()), (6, 195))
        self.assertNotIn(128, pairs)
        self.assertEqual(len(emulate_csi_reports.trusted_pairs(64)), 64)

    def test_decorrelation_ignores_gain_and_flags_flat_frames(self):
        x = np.array([1, 5, 2, 8, 3], dtype=float)
        self.assertAlmostEqual(emulate_csi_reports.decorrelation(x, 3 * x), 0.0)
        self.assertAlmostEqual(emulate_csi_reports.decorrelation(x, -x + 10), 2.0)
        self.assertEqual(emulate_csi_reports.decorrelation(x, np.full(5, 4.0)), -1.0)

    def test_fast_frames_are_thinned_so_the_slow_lag_exists(self):
        times = np.arange(0, 2000, 10.0)  # 100 frames/s
        kept = emulate_csi_reports.thin(times, 22.0)
        self.assertTrue(np.all(np.diff(times[kept]) >= 22.0))
        self.assertLess(len(kept), len(times) / 2)

    def test_reports_every_200_ms_with_both_lags_on_a_steady_stream(self):
        rng = np.random.default_rng(1)
        frames, pairs = 400, 64
        csi = rng.integers(-40, 40, size=(frames, 2 * pairs)).astype(np.int8)
        reports = emulate_csi_reports.emulate(csi, np.arange(frames) * 25.0)
        self.assertEqual([r["timeMs"] for r in reports[:3]], [200, 400, 600])
        self.assertTrue(all(len(r["amplitude"]) == 8 for r in reports))
        later = reports[5:]
        self.assertTrue(all("jitter" in r and "jitterSlow" in r for r in later))
        # Independent random frames are decorrelated: jitter near 1.
        self.assertGreater(np.median([r["jitter"] for r in later]), 0.8)

    def test_a_gap_longer_than_four_lags_drops_the_comparison(self):
        csi = np.ones((60, 128), dtype=np.int8)
        csi[:, ::3] = 5
        times = np.concatenate([np.arange(30) * 25.0, 5000 + np.arange(30) * 25.0])
        reports = emulate_csi_reports.emulate(csi, times)
        after_gap = [r for r in reports if 5000 < r["timeMs"] <= 5200]
        self.assertTrue(after_gap)
        self.assertTrue(all("jitterSlow" not in r for r in after_gap))


if __name__ == "__main__":
    unittest.main()

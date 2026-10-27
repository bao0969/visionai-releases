from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from training.prepare_external_cctv import (
    SourcePolicyError,
    _sample_times,
    build_candidate_records,
    classify_sphar_file,
    default_sources,
    load_registry,
    require_source_allowed,
    write_candidates,
)


class RealCctvSourceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.registry = load_registry()

    def test_recommended_sources_exclude_research_only(self):
        source_ids = {source.id for source in default_sources(self.registry)}
        self.assertIn("fpi-det", source_ids)
        self.assertIn("cap", source_ids)
        self.assertIn("otw", source_ids)
        self.assertIn("sphar-permissive", source_ids)
        self.assertNotIn("us-cctv-weapons-research", source_ids)

    def test_action_sources_keep_restricted_data_out_of_defaults(self):
        source_ids = {source.id for source in default_sources(self.registry)}
        for allowed in ("meva", "caucafall", "gmdcsa24"):
            self.assertIn(allowed, source_ids)
        for restricted in (
            "bus-violence",
            "airtlab-violence",
            "rwf-2000",
            "ur-fall",
            "omnifall",
            "pyskl-2d-skeletons",
        ):
            self.assertTrue(self.registry[restricted].research_only)
            self.assertNotIn(restricted, source_ids)
        # YouTube-sourced or undocumented media needs a human licence review first.
        for unreviewed in ("surveillance-camera-fight", "smoking-cctv-roboflow"):
            self.assertNotIn(unreviewed, source_ids)

    def test_research_only_source_requires_explicit_opt_in(self):
        source = self.registry["us-cctv-weapons-research"]
        with self.assertRaises(SourcePolicyError):
            require_source_allowed(source)
        require_source_allowed(source, allow_research_only=True)

    def test_sphar_filter_accepts_only_compatible_prefixes(self):
        source = self.registry["sphar-permissive"]
        self.assertIsNotNone(classify_sphar_file("utint_0_11_punch.mp4", source))
        self.assertIsNotNone(classify_sphar_file("meva_clip.mp4", source))
        self.assertIsNotNone(classify_sphar_file("virat_scene.mp4", source))
        for blocked in (
            "uccrime_Fighting002_x264.mp4",
            "bitint_box_0001.mp4",
            "ucarg_person01_ground_boxing.mp4",
            "okutama_run.mp4",
            "livevid_kidnap.mp4",
            "casia_fight.mp4",
            "caviar_Fight_Chase.mp4",
        ):
            self.assertIsNone(classify_sphar_file(blocked, source), blocked)

    def test_sample_times_skip_exact_first_frame_when_duration_known(self):
        times = _sample_times(5_000, 1.0, 3)
        self.assertEqual(len(times), 3)
        self.assertGreater(times[0], 0)
        self.assertLess(times[-1], 5_000)

    def test_candidates_keep_source_label_separate_from_ground_truth(self):
        source = self.registry["sphar-permissive"]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "sphar-permissive" / "hitting" / "utint_0_11_punch.mp4"
            path.parent.mkdir(parents=True)
            path.write_bytes(b"fake-video-for-policy-test")
            with patch("training.prepare_external_cctv._video_duration_ms", return_value=2_500):
                records = list(build_candidate_records([path], source, 1.0, 2))
        self.assertEqual(len(records), 2)
        for record in records:
            self.assertEqual(record["source_label"], "hitting")
            self.assertFalse(record["source_label_is_ground_truth"])
            self.assertTrue(record["teacher_policy"]["proposal_only"])
            self.assertFalse(record["teacher_policy"]["may_write_ground_truth"])
            self.assertNotIn("ground_truth", record)

    def test_writer_rejects_ground_truth_in_teacher_candidate(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "candidates.jsonl"
            with self.assertRaises(ValueError):
                write_candidates([{"sample_id": "x", "ground_truth": {}}], output)

    def test_image_candidate_needs_no_opencv(self):
        source = self.registry["fpi-det"]
        with tempfile.TemporaryDirectory() as tmp:
            image = Path(tmp) / "sample.jpg"
            image.write_bytes(b"not-decoded-here")
            records = list(build_candidate_records([image], source, 1.0, 5))
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["timestamp_ms"], 0)
        self.assertIsNone(records[0]["source_label"])

    def test_registry_is_json_serializable_and_unique(self):
        payload = [source.id for source in self.registry.values()]
        self.assertEqual(len(payload), len(set(payload)))
        json.dumps(payload)


if __name__ == "__main__":
    unittest.main()

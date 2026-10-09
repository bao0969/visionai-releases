"""Cross-language parity for the COCO decode path.

The fixture is generated from app/vision.ts (the code that runs in production) by
scripts/make-decode-fixture.ts, so these assertions compare the offline adapter
against production rather than against itself. Before this existed, "mirrors
app/vision.ts" was a claim in a docstring that neither side checked — and three
parts of it were false: the NMS was class-agnostic, had no output cap, and the
posture heuristic was missing the frame-relative minimum-width rule.
"""
from __future__ import annotations

import json
import unittest
from pathlib import Path

import numpy as np

from training.offline_coco_adapter import (
    decode_detections,
    deduplicate_people,
    infer_coarse_posture,
    non_max_suppression,
)

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "coco-decode-parity.json"

# Both sides do the same arithmetic in IEEE-754 doubles on the same inputs, so
# the only expected difference is float32 -> float64 widening of the tensor.
TOLERANCE = 1e-6


class DecodeParityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
        dims = cls.fixture["dims"]
        cls.data = np.array(cls.fixture["data"], dtype=np.float32).reshape(dims[1], dims[2])
        cls.letterbox = cls.fixture["letterbox"]

    def decode(self, case: dict) -> list[dict]:
        return decode_detections(
            self.data,
            set(case["allowedClassIds"]),
            case["threshold"],
            self.letterbox["scale"],
            self.letterbox["padX"],
            self.letterbox["padY"],
            self.fixture["sourceWidth"],
            self.fixture["sourceHeight"],
        )

    def assert_boxes_match(self, produced: list[dict], expected: list[dict], label: str) -> None:
        self.assertEqual(len(produced), len(expected), f"{label}: số lượng box khác nhau")
        for index, (got, want) in enumerate(zip(produced, expected, strict=True)):
            self.assertEqual(got["classId"], want["classId"], f"{label}[{index}] classId")
            self.assertAlmostEqual(got["score"], want["score"], delta=TOLERANCE, msg=f"{label}[{index}] score")
            for axis, key in enumerate(("x1", "y1", "x2", "y2")):
                self.assertAlmostEqual(
                    got["bbox"][axis], want[key], delta=TOLERANCE, msg=f"{label}[{index}] {key}",
                )

    def test_letterbox_geometry_matches_production(self):
        size = self.fixture["inputSize"]
        width = self.fixture["sourceWidth"]
        height = self.fixture["sourceHeight"]
        scale = min(size / width, size / height)
        draw_w, draw_h = round(width * scale), round(height * scale)
        self.assertAlmostEqual(scale, self.letterbox["scale"], delta=TOLERANCE)
        self.assertEqual((size - draw_w) // 2, self.letterbox["padX"])
        self.assertEqual((size - draw_h) // 2, self.letterbox["padY"])
        self.assertEqual(draw_w, self.letterbox["drawWidth"])
        self.assertEqual(draw_h, self.letterbox["drawHeight"])

    def test_each_branch_decodes_identically_to_production(self):
        for case in self.fixture["cases"]:
            with self.subTest(case=case["name"]):
                self.assert_boxes_match(self.decode(case), case["expected"], case["name"])

    def test_phone_candidate_survives_a_point_where_person_scores_higher(self):
        """The case a merged allowlist loses. One decode over {0, 67} would take
        the argmax and drop the phone wherever the person score is higher, so the
        shared model has to be decoded once per branch."""
        phone = next(case for case in self.fixture["cases"] if case["name"] == "phone")
        posture = next(case for case in self.fixture["cases"] if case["name"] == "posture")
        produced_phones = self.decode(phone)
        produced_people = self.decode(posture)
        merged = decode_detections(
            self.data, {0, 67}, min(phone["threshold"], posture["threshold"]),
            self.letterbox["scale"], self.letterbox["padX"], self.letterbox["padY"],
            self.fixture["sourceWidth"], self.fixture["sourceHeight"],
        )
        merged_phones = [item for item in merged if item["classId"] == 67]
        branch_scores = sorted(round(item["score"], 4) for item in produced_phones)
        merged_scores = sorted(round(item["score"], 4) for item in merged_phones)
        self.assertNotEqual(
            branch_scores,
            merged_scores,
            "một lần decode chung allowlist phải cho kết quả khác, nên không được dùng để gộp hai nhánh",
        )
        # The specific candidate that disappears: its point scores 0.40 for person
        # and 0.31 for phone, so a shared argmax reports a person and the phone is
        # never emitted at all.
        self.assertIn(0.31, [round(item["score"], 2) for item in produced_phones])
        self.assertNotIn(0.31, [round(item["score"], 2) for item in merged_phones])
        self.assertTrue(produced_people, "nhánh người vẫn phải có box")

    def test_nms_is_class_wise(self):
        person = {"bbox": [100.0, 100.0, 300.0, 500.0], "score": 0.9, "classId": 0}
        phone_inside = {"bbox": [150.0, 150.0, 290.0, 480.0], "score": 0.5, "classId": 67}
        kept = non_max_suppression([person, phone_inside])
        self.assertEqual(len(kept), 2, "điện thoại nằm trong người không được bị NMS của lớp khác loại bỏ")

        duplicate_person = {"bbox": [104.0, 102.0, 304.0, 498.0], "score": 0.8, "classId": 0}
        kept_same_class = non_max_suppression([person, duplicate_person])
        self.assertEqual(len(kept_same_class), 1)

    def test_nms_caps_output_like_production(self):
        boxes = [
            {"bbox": [float(index) * 50, 0.0, float(index) * 50 + 40, 40.0], "score": 0.9, "classId": 0}
            for index in range(60)
        ]
        self.assertEqual(len(non_max_suppression(boxes)), 40)

    def test_posture_heuristic_matches_production_including_unknown(self):
        people = [
            {"bbox": item["bbox"] if "bbox" in item else [item["x1"], item["y1"], item["x2"], item["y2"]],
             "score": item["score"], "classId": 0}
            for item in (
                {"x1": entry["x1"], "y1": entry["y1"], "x2": entry["x2"], "y2": entry["y2"], "score": entry["score"]}
                for entry in self.fixture["posture"]["expected"]
            )
        ]
        produced = infer_coarse_posture(
            deduplicate_people(people), frame_width=self.fixture["sourceWidth"],
        )
        self.assertEqual(
            [item["posture"] for item in produced],
            [item["posture"] for item in self.fixture["posture"]["expected"]],
        )

    def test_narrow_box_is_unknown_not_sitting(self):
        # 2% of a 960px frame: the aspect ratio is set by how the occlusion cut
        # the box, so neither label is supported.
        narrow = [{"bbox": [100.0, 100.0, 120.0, 220.0], "score": 0.8, "classId": 0}]
        self.assertEqual(infer_coarse_posture(narrow, frame_width=960)[0]["posture"], "unknown")
        # Without a frame width the rule cannot run, which is why the production
        # call site always passes one.
        self.assertIn(infer_coarse_posture(narrow)[0]["posture"], {"standing", "sitting"})


if __name__ == "__main__":
    unittest.main()

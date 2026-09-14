import argparse
import unittest

from training.locateanything_teacher import (
    PRESETS,
    TeacherQuery,
    build_grounding_prompt,
    make_teacher_record,
    parse_boxes,
    parse_custom_query,
    resolve_queries,
)


class LocateAnythingTeacherTests(unittest.TestCase):
    def test_parse_boxes_scales_normalized_coordinates(self):
        boxes = parse_boxes("person <box><100><200><900><800></box>", 2000, 1000)
        self.assertEqual(len(boxes), 1)
        self.assertEqual(boxes[0]["normalized_1000"], [100, 200, 900, 800])
        self.assertEqual(boxes[0]["bbox"], [200.0, 200.0, 1800.0, 800.0])

    def test_parse_boxes_clamps_and_rejects_degenerate_boxes(self):
        answer = (
            "<box><0><0><1200><1000></box> "
            "<box><500><500><400><600></box> "
            "<box><10><10><10><20></box>"
        )
        boxes = parse_boxes(answer, 100, 100)
        self.assertEqual(len(boxes), 1)
        self.assertEqual(boxes[0]["normalized_1000"], [0, 0, 1000, 1000])
        self.assertEqual(boxes[0]["bbox"], [0.0, 0.0, 100.0, 100.0])

    def test_parse_boxes_requires_positive_image_size(self):
        with self.assertRaises(ValueError):
            parse_boxes("", 0, 100)

    def test_prompt_uses_documented_grounding_template(self):
        self.assertEqual(
            build_grounding_prompt("person holding a knife"),
            "Locate all the instances that match the following description: person holding a knife.",
        )

    def test_custom_query_parser(self):
        query = parse_custom_query("helmet = person wearing a helmet")
        self.assertEqual(query, TeacherQuery("helmet", "person wearing a helmet"))
        with self.assertRaises(argparse.ArgumentTypeError):
            parse_custom_query("missing-separator")

    def test_custom_queries_replace_preset_and_duplicate_labels_fail(self):
        custom = [TeacherQuery("helmet", "helmet")]
        self.assertEqual(resolve_queries("objects", custom), custom)
        with self.assertRaises(ValueError):
            resolve_queries(
                "objects",
                [TeacherQuery("helmet", "helmet"), TeacherQuery("helmet", "hard hat")],
            )

    def test_visionai_preset_has_object_and_behavior_queries(self):
        queries = resolve_queries("visionai", [])
        labels = {q.label for q in queries}
        self.assertEqual(labels, set(PRESETS["visionai"]))
        self.assertTrue({"person", "cell_phone", "knife"}.issubset(labels))
        self.assertTrue({"sitting", "standing", "using_phone", "holding_knife"}.issubset(labels))

    def test_teacher_record_is_explicitly_not_ground_truth(self):
        candidate = {
            "sample_id": "sample-1",
            "session_id": "session-1",
            "video_id": "cam-1",
            "media_path": "clip.mp4",
            "timestamp_ms": 2000,
            "camera": {"camera_id": "cam1"},
            "review": {"status": "pending"},
        }
        record = make_teacher_record(candidate, [], model_id="nvidia/LocateAnything-3B")
        self.assertTrue(record["teacher"]["not_ground_truth"])
        self.assertTrue(record["teacher"]["review_required"])
        self.assertFalse(record["teacher"]["confidence_available"])
        self.assertNotIn("ground_truth", record)
        self.assertEqual(record["source_candidate"], candidate)


if __name__ == "__main__":
    unittest.main()

import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image

from training.prepare_kit_knife import knife_labels, prepare, recording_identity


class KitKnifeTests(unittest.TestCase):
    def test_publisher_knife_class_is_remapped_without_turning_tools_into_knives(self):
        labels, objects = knife_labels("2 0.5 0.5 0.2 0.2\n3 0.2 0.2 0.1 0.1\n",
                                       ["unused1", "bowl", "knife", "screwdriver"])
        self.assertEqual(labels, ["0 0.5 0.5 0.2 0.2"])
        self.assertEqual(objects, ["screwdriver"])
        self.assertEqual(knife_labels("3 0.2 0.2 0.1 0.1", ["unused1", "bowl", "knife", "screwdriver"])[0], [])

    def test_different_takes_on_same_day_keep_one_split(self):
        left = recording_identity("recording_11-12-2018_16-25-22.271_rgb_frame_328")
        right = recording_identity("recording_11-12-2018_13-29-46.744_rgb_frame_14")
        self.assertEqual(left[0], right[0])
        self.assertEqual(left[2], "val")
        self.assertEqual(right[2], "val")
        with self.assertRaises(ValueError):
            recording_identity("recording_01-01-2026_unknown_rgb_frame_1")

    def source(self, root):
        source = root / "publisher"
        (source / "images").mkdir(parents=True)
        (source / "labels").mkdir()
        (source / "object_class_names.txt").write_text("unused1\nbowl\nknife\nscrewdriver\n")
        names = []
        for index, day in enumerate(["10-15-2018", "11-12-2018", "11-16-2018"]):
            stem = f"recording_{day}_16-25-22.271_rgb_frame_1"
            Image.new("RGB", (40, 40), (index*50, 0, 0)).save(source / "images" / (stem+".jpg"))
            (source / "labels" / (stem+".txt")).write_text("2 0.5 0.5 0.2 0.2\n3 0.2 0.2 0.1 0.1\n")
            names.append(stem)
        return source, names

    def test_corpus_keeps_provenance_and_scientific_only_restriction(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, _ = self.source(root)
            output = root / "corpus"
            manifest = prepare(source, output, workers=1)
            self.assertFalse(manifest["production_promotion_eligible"])
            self.assertTrue(manifest["research_only"])
            self.assertEqual({r["split"] for r in manifest["records"]}, {"train", "val", "test"})
            self.assertEqual(len(manifest["records"]), 3)
            for row in manifest["records"]:
                self.assertEqual(row["boxes"], 1)
                self.assertEqual((output / row["label"]).read_text(), "0 0.5 0.5 0.2 0.2\n")
                self.assertEqual(len(row["publisher_label_sha256"]), 64)
                self.assertEqual((output / row["image"]).read_bytes(), (source / "images" / row["source_name"]).read_bytes())
            saved = json.loads((output / "split_manifest.json").read_text())
            self.assertEqual(saved["records"], manifest["records"])
            with self.assertRaisesRegex(ValueError, "preserve"):
                prepare(source, output)

    def test_missing_annotation_is_not_a_negative_and_copies_across_days_are_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, names = self.source(root)
            label = source / "labels" / (names[0]+".txt")
            original = label.read_text()
            label.unlink()
            with self.assertRaises(FileNotFoundError):
                prepare(source, root / "missing", workers=1)
            self.assertFalse((root / "missing").exists())
            label.write_text(original)
            (source / "images" / (names[2]+".jpg")).write_bytes((source / "images" / (names[0]+".jpg")).read_bytes())
            with self.assertRaisesRegex(ValueError, "identical image bytes"):
                prepare(source, root / "copied", workers=1)
            self.assertFalse((root / "copied").exists())

    def test_invalid_or_unknown_boxes_are_not_silently_dropped(self):
        for row in ["2 nan 0.5 0.2 0.2", "2 0 0.5 0.2 0.2", "5 0.5 0.5 0.2 0.2", "2 0.5 0.5"]:
            with self.subTest(row=row), self.assertRaises(ValueError):
                knife_labels(row, ["unused1", "bowl", "knife", "screwdriver"])


if __name__ == "__main__":
    unittest.main()

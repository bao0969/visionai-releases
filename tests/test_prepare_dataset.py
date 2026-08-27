import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))

from training.prepare_dataset import (  # noqa: E402
    MetadataValidationError,
    deduplicate_samples,
    split_samples,
    validate_metadata,
)


def sample(sample_id, media_path, session="session-a", video="video-a", window="2026-01-01T00:00"):
    return {
        "id": sample_id,
        "media_path": media_path,
        "session_id": session,
        "video_id": video,
        "captured_at": "2026-01-01T00:00:00Z",
        "time_window": window,
        "labels": [{"class": "person", "bbox": [0.1, 0.1, 0.4, 0.8]}],
        "review": {"status": "approved", "reviewer": "reviewer-1", "reviewed_at": "2026-01-02T00:00:00Z"},
    }


class MetadataValidationTests(unittest.TestCase):
    def test_valid_document_is_accepted(self):
        document = {"schema_version": "1.0", "samples": [sample("one", "raw/one.pgm")]}
        self.assertEqual(validate_metadata(document), document["samples"])

    def test_unreviewed_sample_is_rejected(self):
        item = sample("one", "raw/one.pgm")
        item["review"] = {"status": "pending"}
        with self.assertRaisesRegex(MetadataValidationError, "approved"):
            validate_metadata({"schema_version": "1.0", "samples": [item]})

    def test_invalid_bbox_is_rejected(self):
        item = sample("one", "raw/one.pgm")
        item["labels"][0]["bbox"] = [0.8, 0.1, 0.4, 0.8]
        with self.assertRaisesRegex(MetadataValidationError, "bbox"):
            validate_metadata({"schema_version": "1.0", "samples": [item]})


class LeakageSafeSplitTests(unittest.TestCase):
    def test_session_groups_never_cross_splits(self):
        samples = [sample(f"s{session}-{index}", f"raw/{session}-{index}.pgm", session=session)
                   for session in ("a", "b", "c", "d", "e", "f") for index in range(2)]
        result = split_samples(samples, group_by="session", seed="fixed")
        locations = {}
        for split, items in result.items():
            for item in items:
                locations.setdefault(item["session_id"], set()).add(split)
        self.assertTrue(locations)
        self.assertTrue(all(len(splits) == 1 for splits in locations.values()))
        self.assertEqual(sum(map(len, result.values())), len(samples))

    def test_video_and_time_window_grouping_are_supported(self):
        samples = [
            sample("one", "raw/1.pgm", session="same", video="v1", window="w1"),
            sample("two", "raw/2.pgm", session="same", video="v2", window="w2"),
        ]
        self.assertEqual(sum(map(len, split_samples(samples, "video").values())), 2)
        self.assertEqual(sum(map(len, split_samples(samples, "time-window").values())), 2)


class DedupeTests(unittest.TestCase):
    def test_identical_media_keeps_one_sample(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "same.bin").write_bytes(b"same-image")
            samples = [sample("one", "same.bin"), sample("two", "same.bin", session="b")]
            unique, duplicates = deduplicate_samples(samples, root)
            self.assertEqual([item["id"] for item in unique], ["one"])
            self.assertEqual(duplicates, [{"duplicate_id": "two", "kept_id": "one", "reason": "exact"}])


class CliTests(unittest.TestCase):
    def test_cli_validates_splits_and_copies_approved_samples(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "source"
            source.mkdir()
            metadata_samples = []
            for index in range(6):
                media = source / f"image-{index}.bin"
                media.write_bytes(f"image-{index}".encode())
                metadata_samples.append(sample(str(index), media.name, session=f"session-{index}"))
            metadata = source / "metadata.json"
            metadata.write_text(json.dumps({"schema_version": "1.0", "samples": metadata_samples}), encoding="utf-8")
            output = root / "prepared"
            command = [sys.executable, str(REPO_ROOT / "training" / "prepare_dataset.py"),
                       "--metadata", str(metadata), "--source-root", str(source),
                       "--output", str(output), "--group-by", "session", "--mode", "copy"]
            completed = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(completed.returncode, 0, completed.stderr)
            manifest = json.loads((output / "split_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["counts"]["total"], 6)
            self.assertEqual(len(list(output.glob("*/*/*.bin"))), 6)


if __name__ == "__main__":
    unittest.main()

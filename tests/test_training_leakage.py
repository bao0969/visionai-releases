import tempfile
import unittest
from pathlib import Path

from training.evaluate_golden_cctv import find_training_overlap, hash_corpus

# Two distinct PNG payloads. Content differs; what matters to the check is
# whether the bytes recur, not what they depict.
PNG_A = bytes.fromhex(
    "89504e470d0a1a0a0000000d494844520000000100000001080600000"
    "01f15c4890000000a49444154789c6300010000050001"
    "0d0a2db40000000049454e44ae426082"
)
PNG_B = PNG_A[:-12] + b"\x00" * 8 + PNG_A[-4:]


def record(sample_id, media_path, split="final_test"):
    return {"sample_id": sample_id, "split": split, "media_path": str(media_path)}


class TrainingLeakageTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.corpus = self.root / "train" / "images"
        self.corpus.mkdir(parents=True)
        self.golden = self.root / "golden"
        self.golden.mkdir()
        self.addCleanup(self._tmp.cleanup)

    def write(self, path: Path, payload: bytes) -> Path:
        path.write_bytes(payload)
        return path

    def test_catches_same_bytes_under_a_different_filename(self):
        """The real leak looked clean by filename.

        Dataset preparation renamed Knife_scenario_1.png to cctv-<hash>.png,
        so every path-based comparison found nothing while 90% of the scored
        split had in fact been trained on.
        """
        self.write(self.corpus / "cctv-0885231112e8115a.png", PNG_A)
        scored = self.write(self.golden / "Knife_scenario_1.png", PNG_A)

        result = find_training_overlap([record("s1", scored)], [self.corpus])

        self.assertEqual(result["overlap_count"], 1)
        self.assertEqual(result["overlap_by_split"], {"final_test": 1})
        self.assertEqual(result["overlap"][0]["sample_id"], "s1")
        self.assertTrue(result["overlap"][0]["training_file"].endswith("cctv-0885231112e8115a.png"))

    def test_clean_sample_is_not_flagged(self):
        self.write(self.corpus / "cctv-aaaa.png", PNG_A)
        scored = self.write(self.golden / "unseen.png", PNG_B)

        result = find_training_overlap([record("s1", scored)], [self.corpus])

        self.assertEqual(result["overlap_count"], 0)
        self.assertEqual(result["overlap"], [])

    def test_missing_media_is_reported_not_silently_passed(self):
        """A manifest pointing at files that are gone cannot be cleared.

        Treating an unreadable path as clean would let a contaminated set
        pass simply by losing its images.
        """
        result = find_training_overlap([record("s1", self.golden / "khong-ton-tai.png")], [self.corpus])

        self.assertEqual(result["unreadable_sample_ids"], ["s1"])
        self.assertEqual(result["overlap_count"], 0)

    def test_absent_corpus_root_is_tolerated(self):
        result = find_training_overlap([], [self.root / "khong-co-thu-muc"])

        self.assertEqual(result["corpus_size"], 0)
        self.assertEqual(result["overlap_count"], 0)

    def test_corpus_hashing_ignores_non_images(self):
        self.write(self.corpus / "anh.png", PNG_A)
        self.write(self.corpus / "ghi-chu.txt", b"khong phai anh")
        self.write(self.corpus / "nhan.json", b"{}")

        self.assertEqual(len(hash_corpus([self.corpus])), 1)

    def test_counts_are_broken_down_per_split(self):
        self.write(self.corpus / "cctv-bbbb.png", PNG_A)
        a = self.write(self.golden / "a.png", PNG_A)
        b = self.write(self.golden / "b.png", PNG_A)
        c = self.write(self.golden / "c.png", PNG_B)

        result = find_training_overlap(
            [record("s1", a, "final_test"), record("s2", b, "validation"), record("s3", c, "final_test")],
            [self.corpus],
        )

        self.assertEqual(result["overlap_count"], 2)
        self.assertEqual(result["overlap_by_split"], {"final_test": 1, "validation": 1})
        self.assertEqual(result["checked"], 3)


if __name__ == "__main__":
    unittest.main()

import gzip
import hashlib
import io
import pickle
import tempfile
import unittest
import zipfile
from pathlib import Path

from training import provenance_audit as audit


class ProvenanceAuditTests(unittest.TestCase):
    def test_rehash_reports_match_mismatch_missing_and_extra(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "fresh"
            (root / "a").mkdir(parents=True)
            (root / "a" / "same.mp4").write_bytes(b"video")
            (root / "changed.csv").write_bytes(b"new")
            (root / "extra.txt").write_bytes(b"x")
            listing = Path(tmp) / "list.txt.gz"
            lines = [
                f"{hashlib.sha256(b'video').hexdigest()}  pack/src/a/same.mp4",
                f"{hashlib.sha256(b'old').hexdigest()}  pack/src/changed.csv",
                f"{hashlib.sha256(b'gone').hexdigest()}  pack/src/gone.mp4",
                f"{hashlib.sha256(b'other').hexdigest()}  pack/other/file.mp4",
            ]
            with gzip.open(listing, "wt") as handle:
                handle.write("\n".join(lines) + "\n")
            result = audit.rehash(audit.read_hash_list(listing), "pack/src/", root)
        self.assertEqual(result["expected_files"], 3)
        self.assertEqual(result["matched"], 1)
        self.assertEqual(result["mismatched"], ["changed.csv"])
        self.assertEqual(result["missing"], ["gone.mp4"])
        self.assertEqual(result["extra_in_fresh_copy"], ["extra.txt"])
        self.assertEqual(result["verdict"], "NO_MATCH")

    def test_full_match_verdict(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "v.mp4").write_bytes(b"v")
            entries = {"p/v.mp4": hashlib.sha256(b"v").hexdigest()}
            self.assertEqual(audit.rehash(entries, "p/", root)["verdict"], "MATCH")

    def test_rejects_non_sha256sum_lines(self):
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.txt"
            bad.write_text("not a hash line\n")
            with self.assertRaises(ValueError):
                audit.read_hash_list(bad)

    def test_checkpoint_strings_are_read_without_unpickling(self):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("ckpt/data.pkl", pickle.dumps({
                "train_args": {"data": "datasets/processed/weapon_yolo_v1/data.yaml"},
                "git": "checkpoint: VisionAI training 2026-09-15_14-17-23"}, protocol=2))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "best.pt"
            path.write_bytes(buffer.getvalue())
            found = audit.checkpoint_strings(path)
        self.assertEqual(found["data_yaml"], ["datasets/processed/weapon_yolo_v1/data.yaml"])
        self.assertTrue(found["notes"][0].startswith("checkpoint: VisionAI training 2026-09-15"))

    def test_lfs_pointer_parsing(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "best.pt"
            path.write_text("version https://git-lfs.github.com/spec/v1\noid sha256:" + "a" * 64 + "\nsize 42\n")
            self.assertEqual(audit.lfs_pointer(path), {"oid": "a" * 64, "size": 42})


if __name__ == "__main__":
    unittest.main()

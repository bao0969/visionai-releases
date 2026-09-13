"""End-to-end tests for the golden-CCTV evaluator's command line.

These drive `main()` the way a release actually does, because every bug they
cover lived in the gap between the scoring helpers (which were correct) and what
the CLI published: a run whose media was entirely missing still printed
BENCHMARKED and exited 0, and `--allow-training-overlap` quietly upgraded a
contaminated run to a clean status.
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]


def make_image(path: Path, seed: int, size: tuple[int, int] = (128, 128), fmt: str | None = None) -> Path:
    """Write a deterministic image whose *structure* depends on the seed.

    Blocks of random grey, upscaled with nearest-neighbour: different seeds give
    genuinely different layouts (so the near-duplicate check must not confuse
    them), while the block edges survive JPEG compression (so the same seed saved
    in another format must still be recognised as the same picture)."""
    import random

    from PIL import Image

    rng = random.Random(seed)
    blocks = 8
    small = Image.new("L", (blocks, blocks))
    small.putdata([rng.randrange(256) for _ in range(blocks * blocks)])
    image = small.resize(size, Image.Resampling.NEAREST).convert("RGB")
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, format=fmt, quality=95) if fmt == "JPEG" else image.save(path, format=fmt)
    return path


def record(
    sample_id: str,
    media_path: Path,
    split: str = "final_test",
    behavior: str = "knife",
    video: str = "v1",
    truth: list | None = None,
    prediction: list | None = None,
    prediction_status: str | None = "ran",
) -> dict:
    entry = {
        "schema_version": "1.0",
        "sample_id": sample_id,
        "split": split,
        "session_id": f"session-{video}",
        "video_id": video,
        "media_path": str(media_path),
        "timestamp_ms": 0,
        "behavior": behavior,
        "ground_truth": truth if truth is not None else [{"label": "knife", "bbox": [0, 0, 10, 10]}],
        "prediction": prediction if prediction is not None
        else [{"label": "knife", "bbox": [0, 0, 10, 10], "confidence": 0.9}],
        "camera": {
            "camera_id": "cam-1", "view": "high-angle",
            "distance": "medium", "occlusion": "none", "lighting": "indoor",
        },
        "near_duplicate_group": f"{video}-segment-1",
        "notes": "",
        "provenance": {"source": "user-cctv", "license": "owner-authorized", "usable": True},
        "review": {"status": "approved", "reviewer": "reviewer-1", "reviewed_at": "2026-09-04T00:00:00Z"},
    }
    if prediction_status is not None:
        entry["prediction_status"] = prediction_status
    return entry


class GoldenCctvCliTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.media = self.root / "media"
        self.corpus = self.root / "train" / "images"
        self.corpus.mkdir(parents=True)
        self.model = self.root / "model.onnx"
        self.model.write_bytes(b"fake onnx weights")
        self.addCleanup(self._tmp.cleanup)

    def write_manifest(self, records: list[dict]) -> Path:
        path = self.root / "golden.jsonl"
        path.write_text(
            "\n".join(json.dumps(item, ensure_ascii=False) for item in records) + "\n",
            encoding="utf-8",
        )
        return path

    def run_cli(self, *args: str) -> tuple[int, dict, dict]:
        report_path = self.root / "report.json"
        errors_path = self.root / "errors.jsonl"
        completed = subprocess.run(
            [
                sys.executable, "-m", "training.evaluate_golden_cctv",
                "--report", str(report_path),
                "--errors", str(errors_path),
                *args,
            ],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
        )
        printed = json.loads(completed.stdout.strip().splitlines()[-1]) if completed.stdout.strip() else {}
        report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.exists() else {}
        return completed.returncode, printed, report

    def clean_args(self, manifest: Path) -> list[str]:
        return [
            "--manifest", str(manifest),
            "--split", "final_test",
            "--model", str(self.model),
            "--training-corpus", str(self.corpus),
        ]

    # --- Happy path, so the failure cases below mean something ---------------

    def test_clean_run_is_benchmarked_and_records_model_hash(self):
        make_image(self.corpus / "train-1.png", seed=1)
        scored = make_image(self.media / "scored-1.png", seed=9)
        manifest = self.write_manifest([record("s1", scored)])

        code, printed, report = self.run_cli(*self.clean_args(manifest))

        self.assertEqual(report.get("status"), "BENCHMARKED", report)
        self.assertEqual(code, 0)
        self.assertEqual(printed["status"], "BENCHMARKED")
        # The metrics are only attributable if the artefact that produced them is
        # identified. A bare path is not an identity.
        self.assertEqual(len(report["model"]["sha256"]), 64)
        self.assertEqual(report["model"]["path"], str(self.model))
        self.assertEqual(len(report["training_leakage"]["corpus_manifest_sha256"]), 64)
        self.assertEqual(report["coverage"]["scored"], 1)

    # --- Missing evidence must not publish a generalisation metric -----------

    def test_missing_media_is_not_benchmarked(self):
        make_image(self.corpus / "train-1.png", seed=1)
        manifest = self.write_manifest([record("s1", self.media / "khong-ton-tai.png")])

        code, printed, report = self.run_cli(*self.clean_args(manifest))

        self.assertIn(report.get("status"), {"DATA_GAP", "UNVERIFIED"}, report)
        self.assertNotEqual(code, 0)
        self.assertIn("s1", report["training_leakage"]["unreadable_sample_ids"])
        self.assertRegex(report["reason"], "(?i)media|unreadable|thiếu")

    def test_absent_training_corpus_is_unverified_not_clean(self):
        scored = make_image(self.media / "scored-1.png", seed=9)
        manifest = self.write_manifest([record("s1", scored)])

        code, printed, report = self.run_cli(
            "--manifest", str(manifest), "--split", "final_test",
            "--model", str(self.model),
            "--training-corpus", str(self.root / "khong-co-thu-muc"),
        )

        self.assertEqual(report.get("status"), "UNVERIFIED", report)
        self.assertNotEqual(code, 0)
        self.assertRegex(report["reason"], "(?i)corpus")

    def test_missing_model_argument_is_unverified(self):
        make_image(self.corpus / "train-1.png", seed=1)
        scored = make_image(self.media / "scored-1.png", seed=9)
        manifest = self.write_manifest([record("s1", scored)])

        code, printed, report = self.run_cli(
            "--manifest", str(manifest), "--split", "final_test",
            "--training-corpus", str(self.corpus),
        )

        self.assertEqual(report.get("status"), "UNVERIFIED", report)
        self.assertNotEqual(code, 0)
        self.assertRegex(report["reason"], "(?i)model")

    # --- Leakage ------------------------------------------------------------

    def test_exact_overlap_is_leaked_and_blocks_promotion(self):
        make_image(self.corpus / "train-1.png", seed=5)
        scored = make_image(self.media / "scored-1.png", seed=5)
        manifest = self.write_manifest([record("s1", scored)])

        code, printed, report = self.run_cli(*self.clean_args(manifest))

        self.assertEqual(report["status"], "LEAKED")
        self.assertNotEqual(code, 0)
        self.assertEqual(report["promotable"], False)

    def test_allow_training_overlap_keeps_leaked_status(self):
        make_image(self.corpus / "train-1.png", seed=5)
        scored = make_image(self.media / "scored-1.png", seed=5)
        manifest = self.write_manifest([record("s1", scored)])

        code, printed, report = self.run_cli(*self.clean_args(manifest), "--allow-training-overlap")

        # The flag buys diagnostic metrics, never a clean bill of health.
        self.assertEqual(report["status"], "LEAKED", report)
        self.assertNotEqual(code, 0)
        self.assertEqual(report["promotable"], False)
        self.assertEqual(report["metrics_are_diagnostic_only"], True)
        self.assertIn("behaviors", report)

    def test_reencoded_copy_is_caught_as_near_duplicate(self):
        """Renaming was already caught by content hashing. Re-encoding was not:
        saving the same picture as JPEG changes every byte, so a training image
        could be scored as held-out simply by changing format."""
        make_image(self.corpus / "train-1.png", seed=7)
        scored = make_image(self.media / "scored-1.jpg", seed=7, fmt="JPEG")
        manifest = self.write_manifest([record("s1", scored)])

        code, printed, report = self.run_cli(*self.clean_args(manifest))

        self.assertEqual(report["status"], "LEAKED", report)
        self.assertNotEqual(code, 0)
        self.assertEqual(report["training_leakage"]["near_duplicate_count"], 1)
        self.assertEqual(report["training_leakage"]["near_duplicate"][0]["sample_id"], "s1")

    def test_visually_different_image_is_not_flagged_as_near_duplicate(self):
        make_image(self.corpus / "train-1.png", seed=7)
        scored = make_image(self.media / "scored-1.jpg", seed=200, fmt="JPEG")
        manifest = self.write_manifest([record("s1", scored)])

        code, printed, report = self.run_cli(*self.clean_args(manifest))

        self.assertEqual(report["status"], "BENCHMARKED", report)
        self.assertEqual(report["training_leakage"]["near_duplicate_count"], 0)

    def test_training_manifest_session_overlap_is_leaked(self):
        """Same session or source video on both sides is a leak even when no
        single frame matches: neighbouring frames of one recording are not
        independent samples."""
        make_image(self.corpus / "train-1.png", seed=1)
        scored = make_image(self.media / "scored-1.png", seed=9)
        training_manifest = self.root / "training-manifest.json"
        training_manifest.write_text(json.dumps({
            "video_ids": ["v1"],
            "session_ids": ["session-v1"],
            "near_duplicate_groups": [],
        }), encoding="utf-8")
        manifest = self.write_manifest([record("s1", scored)])

        code, printed, report = self.run_cli(
            *self.clean_args(manifest), "--training-manifest", str(training_manifest),
        )

        self.assertEqual(report["status"], "LEAKED", report)
        self.assertNotEqual(code, 0)
        self.assertEqual(report["training_leakage"]["group_overlap"]["video_id"], ["v1"])

    # --- Missing inference is not a negative ---------------------------------

    def test_failed_inference_is_not_counted_as_a_true_negative(self):
        make_image(self.corpus / "train-1.png", seed=1)
        scored = make_image(self.media / "scored-1.png", seed=9)
        manifest = self.write_manifest([
            record("s1", scored, truth=[{"label": "knife", "bbox": [0, 0, 10, 10]}],
                   prediction=[], prediction_status="failed"),
        ])

        code, printed, report = self.run_cli(*self.clean_args(manifest))

        self.assertEqual(report["status"], "DATA_GAP", report)
        self.assertNotEqual(code, 0)
        self.assertEqual(report["coverage"]["by_prediction_status"]["failed"], 1)
        self.assertEqual(report["coverage"]["scored"], 0)

    def test_genuinely_empty_prediction_is_a_valid_negative(self):
        make_image(self.corpus / "train-1.png", seed=1)
        scored = make_image(self.media / "scored-1.png", seed=9)
        manifest = self.write_manifest([
            record("s1", scored, truth=[], prediction=[], prediction_status="ran"),
        ])

        code, printed, report = self.run_cli(*self.clean_args(manifest))

        self.assertEqual(report["status"], "BENCHMARKED", report)
        self.assertEqual(code, 0)
        self.assertEqual(report["behaviors"]["knife"]["thresholds"]["0.45"]["tn"], 1)

    def test_unrecorded_inference_status_is_unverified(self):
        make_image(self.corpus / "train-1.png", seed=1)
        scored = make_image(self.media / "scored-1.png", seed=9)
        manifest = self.write_manifest([
            record("s1", scored, truth=[], prediction=[], prediction_status=None),
        ])

        code, printed, report = self.run_cli(*self.clean_args(manifest))

        self.assertEqual(report.get("status"), "UNVERIFIED", report)
        self.assertNotEqual(code, 0)
        self.assertRegex(report["reason"], "(?i)prediction_status")

    # --- Test-split hygiene -------------------------------------------------

    def test_final_test_rejects_threshold_sweep_from_cli(self):
        make_image(self.corpus / "train-1.png", seed=1)
        scored = make_image(self.media / "scored-1.png", seed=9)
        manifest = self.write_manifest([record("s1", scored)])

        code, printed, report = self.run_cli(*self.clean_args(manifest), "--thresholds", "0.3,0.5")

        self.assertNotEqual(code, 0)
        self.assertNotEqual(report.get("status"), "BENCHMARKED")

    def test_empty_split_is_data_gap_not_benchmarked(self):
        make_image(self.corpus / "train-1.png", seed=1)
        scored = make_image(self.media / "scored-1.png", seed=9)
        manifest = self.write_manifest([record("s1", scored, split="validation")])

        code, printed, report = self.run_cli(*self.clean_args(manifest))

        self.assertEqual(report["status"], "DATA_GAP")
        self.assertNotEqual(code, 0)


if __name__ == "__main__":
    unittest.main()

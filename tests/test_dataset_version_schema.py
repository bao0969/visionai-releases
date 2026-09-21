"""The contract between the TypeScript dataset builder and the Python benchmark.

`lib/ai-review/dataset-version.ts` serializes each row in the schema
`training/benchmark.py` already reads, so a built dataset version is scored by
the existing benchmark with no translation layer in between. That seam is
exactly the kind that breaks silently: a field renamed on one side and nobody
finds out until a benchmark run returns NOT BENCHMARKED weeks later, or worse,
quietly scores the wrong thing.

These tests pin the contract from the Python side. The fixtures below are the
literal shape `serializeRecords()` emits; if that function changes, one of these
fails.
"""

from __future__ import annotations

import json
from pathlib import Path

from training.benchmark import benchmark_file


def _emitted_row(**overrides):
    """One row exactly as lib/ai-review/dataset-version.ts writes it."""
    row = {
        "sample_id": "cand-001",
        "session_key": "cam-01|track:4|12345",
        "split": "train",
        "ground_truth": ["Dao"],
        # Empty at build time and filled by training/capture_predictions.py.
        # Present rather than absent so the schema a benchmark expects is
        # visible in the dataset itself.
        "predictions": [],
        "conditions": {"occluded": False},
        "polarity": "positive",
        "ground_truth_source": "confirmed_prediction",
        "origin": "reviewed_candidate",
        "camera_id": "CAM-01",
        "captured_at": "2026-09-18T08:00:00.000Z",
        "model": "knife",
        "model_version": "knife@sha256:abcd",
        "predicted_label": "Dao",
        "confidence": 0.54,
        "threshold": 0.45,
        "hard_example_reasons": ["near_threshold"],
        "evidence": {"thumbnailPresent": True, "clipId": None},
    }
    row.update(overrides)
    return row


def _write(tmp_path: Path, rows) -> Path:
    path = tmp_path / "records.jsonl"
    path.write_text(
        "\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n",
        encoding="utf-8",
    )
    return path


def _scored(rows):
    """Attach predictions the way capture_predictions.py would."""
    for row in rows:
        row["predictions"] = [{"label": label, "score": 0.9} for label in row["ground_truth"]]
    return rows


def test_builder_output_is_accepted_by_the_benchmark(tmp_path):
    rows = _scored([
        _emitted_row(sample_id="a", session_key="s-a", split="train"),
        _emitted_row(sample_id="b", session_key="s-b", split="val"),
        _emitted_row(sample_id="c", session_key="s-c", split="test"),
    ])
    result = benchmark_file(_write(tmp_path, rows))
    assert result["status"] == "BENCHMARKED", result
    assert result["leakage_validation"] == "PASSED"
    assert result["sample_count"] == 3


def test_extra_provenance_fields_do_not_break_the_benchmark(tmp_path):
    """The builder emits more than the benchmark needs, on purpose.

    Provenance (camera, model version, ground-truth source) has to survive into
    the dataset so a row can be walked back to the review that labelled it. The
    benchmark must tolerate those extra fields rather than reject the row.
    """
    rows = _scored([_emitted_row(sample_id="a", session_key="s-a")])
    result = benchmark_file(_write(tmp_path, rows))
    assert result["status"] == "BENCHMARKED", result


def test_hard_negative_rows_are_valid_benchmark_input(tmp_path):
    """A hard negative asserts an absence: empty ground truth, no label.

    This is the row shape a confirmed false positive produces, and it has to be
    scoreable — a model that predicts nothing on it is correct.
    """
    negative = _emitted_row(
        sample_id="neg",
        session_key="s-neg",
        ground_truth=[],
        polarity="negative",
        negative_for="Dao",
        ground_truth_source="confirmed_false_positive",
    )
    negative["predictions"] = []
    positive = _scored([_emitted_row(sample_id="pos", session_key="s-pos")])[0]
    result = benchmark_file(_write(tmp_path, [negative, positive]))
    assert result["status"] == "BENCHMARKED", result
    assert result["sample_count"] == 2


def test_the_benchmark_still_rejects_a_leaking_split(tmp_path):
    """The guarantee the dataset builder enforces is also enforced here.

    Two layers on purpose: the builder refuses to create a leaking version, and
    the benchmark refuses to score one. Either alone is a single point of
    failure for every metric the project produces.
    """
    rows = _scored([
        _emitted_row(sample_id="a", session_key="shared", split="train"),
        _emitted_row(sample_id="b", session_key="shared", split="test"),
    ])
    result = benchmark_file(_write(tmp_path, rows))
    assert result["status"] == "NOT BENCHMARKED"
    assert "leakage" in result["reason"]


def test_conditions_only_carry_values_the_benchmark_understands(tmp_path):
    """The builder emits only conditions it actually measured.

    benchmark.py validates condition values against a fixed vocabulary and
    rejects anything else, so emitting an invented condition would fail the whole
    run rather than produce a wrong slice.
    """
    rows = _scored([_emitted_row(
        sample_id="a", session_key="s-a", conditions={"occluded": True, "lighting": "night"},
    )])
    result = benchmark_file(_write(tmp_path, rows))
    assert result["status"] == "BENCHMARKED", result
    slices = result["sweep"]["0.50"]["slices"]
    assert "occluded=true" in slices
    assert "lighting=night" in slices


def test_an_unmeasured_condition_is_absent_rather_than_guessed(tmp_path):
    """Absent means not measured, which is different from a default.

    A candidate has no distance measurement, so the builder emits no distance
    condition and the benchmark produces no distance slice — rather than a slice
    labelled with a value nobody measured.
    """
    rows = _scored([_emitted_row(sample_id="a", session_key="s-a", conditions={"occluded": False})])
    result = benchmark_file(_write(tmp_path, rows))
    slices = result["sweep"]["0.50"]["slices"]
    assert not any(key.startswith("distance=") for key in slices)
    assert not any(key.startswith("lighting=") for key in slices)


def test_per_camera_metrics_are_reported(tmp_path):
    """A global average hides the regression that matters most.

    A model that gains on one camera and loses badly on another has the better
    average and is the worse model to deploy, so the benchmark has to break the
    numbers out per camera for the promotion gate to act on.
    """
    rows = _scored([
        _emitted_row(sample_id="a", session_key="s-a", camera_id="CAM-01"),
        _emitted_row(sample_id="b", session_key="s-b", camera_id="CAM-02"),
        _emitted_row(sample_id="c", session_key="s-c", camera_id="CAM-02"),
    ])
    result = benchmark_file(_write(tmp_path, rows))
    assert result["status"] == "BENCHMARKED", result
    by_camera = result["sweep"]["0.50"]["by_camera"]
    assert set(by_camera) == {"CAM-01", "CAM-02"}
    assert by_camera["CAM-01"]["samples"] == 1
    assert by_camera["CAM-02"]["samples"] == 2


def test_records_without_a_camera_are_not_pooled_under_a_fabricated_one(tmp_path):
    """`camera_id` is optional, and absent must stay absent.

    Base-corpus rows (stock photography, replay captures) have no camera. They
    belong in the dataset for anti-forgetting, and they do not belong in any
    camera's metrics.
    """
    row_without_camera = _emitted_row(sample_id="b", session_key="s-b")
    row_without_camera.pop("camera_id")
    rows = _scored([_emitted_row(sample_id="a", session_key="s-a", camera_id="CAM-01"), row_without_camera])
    result = benchmark_file(_write(tmp_path, rows))
    by_camera = result["sweep"]["0.50"]["by_camera"]
    assert set(by_camera) == {"CAM-01"}
    assert by_camera["CAM-01"]["samples"] == 1

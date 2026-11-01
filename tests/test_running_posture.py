import hashlib
import json
from pathlib import Path

import pytest

from training.ingest_running_posture import build_records, participant_group


def test_repeat_filenames_share_participant_group():
    assert participant_group("Runner12 (1).MOV") == participant_group("runner12.MOV")
    assert participant_group("Runner2.MOV") != participant_group("Runner12.MOV")
    assert participant_group("IMG_1234.MOV") is None
    assert participant_group("Named Runner.MOV") is None


def test_verified_media_group_split_and_unknown_identity_benchmark(tmp_path: Path):
    source = tmp_path / "source"
    (source / "files").mkdir(parents=True)
    rows = []
    for i, filename in enumerate([f"Runner{n}{suffix}.MOV" for n in range(1, 16)
                                  for suffix in ("", " (1)")] + ["IMG_123.MOV"]):
        payload = f"test-media-{i}".encode()
        (source / "files" / f"{i}.mov").write_bytes(payload)
        rows.append({"id": str(i), "filename": filename,
                     "content_details": {"sha256_hash": hashlib.sha256(payload).hexdigest()}})
    (source / "file-manifest.json").write_text(json.dumps(rows), encoding="utf-8")
    records = build_records(source, tmp_path)
    groups = {}
    for record in records:
        if record["trainable"]:
            groups.setdefault(record["split_group"], set()).add(record["split"])
    assert all(len(splits) == 1 for splits in groups.values())
    assert {r["split"] for r in records if r["trainable"]} == {"train", "val", "test"}
    assert records[-1]["split"] == "benchmark"
    assert not records[-1]["trainable"]
    (source / "files" / "0.mov").write_bytes(b"corrupt")
    with pytest.raises(ValueError, match="publisher hash mismatch"):
        build_records(source, tmp_path)

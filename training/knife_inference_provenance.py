"""Code portability and parent-image protection for offline knife research."""
from __future__ import annotations

import hashlib
from pathlib import Path


def source_hash(path: Path) -> str:
    """Hash source with LF newlines; data and weights still use exact byte hashes."""
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def inference_code() -> dict:
    from training import evaluate_knife_candidates as parity
    from training import evaluate_knife_ensemble as ensemble
    from training import knife_sliced_inference as sliced
    return {"parity": source_hash(Path(parity.__file__)), "ensemble": source_hash(Path(ensemble.__file__)),
            "sliced": source_hash(Path(sliced.__file__))}


def protected_training_view(rows: list[dict]) -> list[dict]:
    """Prior TEST/VAL rows are exclusions, not a claim they were used to train.

    The legacy leakage checker expects its exclusion side under 'train'. Add
    original parent hashes for transformed crops, retaining the original group.
    """
    result = []
    for row in rows:
        if not row.get("sha256") or not row.get("dhash") or not row.get("group"):
            raise ValueError("protected prior record lacks SHA, dHash or group")
        result.append({**row, "split": "train", "purpose": "protected exclusion only"})
        if row.get("parent_sha256"):
            if not row.get("parent_dhash"):
                raise ValueError("protected training crop parent lacks dHash")
            result.append({**row, "split": "train", "sha256": row["parent_sha256"],
                           "dhash": row["parent_dhash"], "purpose": "protected original parent only"})
    return result

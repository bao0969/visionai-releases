"""Explicit empty-calibration adaptation, with independently reserved validation."""
from dataclasses import dataclass, replace

import numpy as np

from .splits import assert_disjoint

ROLE_ORDER = {"selection": 0, "train": 1, "holdout": 2}


def select_empty(records, candidates, room):
    eligible = [i for i in candidates if records[i].label == 0 and records[i].board_room == room]
    return min(eligible, key=lambda i: (ROLE_ORDER.get(records[i].role, 3), records[i].id)) if eligible else None


@dataclass
class ReferencePlan:
    fold: object
    train: dict
    validation: dict
    test: dict
    validation_reserved: list


def assert_reference_safe(records, plan):
    assert_disjoint(records, plan.fold)
    forbidden_sessions = {records[i].session for i in plan.fold.test + plan.fold.val}
    allowed = set(plan.fold.train + plan.fold.calibration_reserved)
    for mapping in (plan.train, plan.validation, plan.test):
        for room, i in mapping.items():
            if i not in allowed or records[i].session in forbidden_sessions:
                raise ValueError(f"reference is a scored test/validation session: {records[i].id}")
            if records[i].label != 0 or records[i].board_room != room:
                raise ValueError("reference must be an empty recording of the exact receiver/room")
    if any(i not in plan.fold.train for i in plan.train.values()):
        raise ValueError("training reference must come from training split")


def make_reference_plan(records, primary_fold):
    train = {}
    for room in sorted({records[i].board_room for i in primary_fold.train}):
        selected = select_empty(records, primary_fold.train, room)
        if selected is not None:
            train[room] = selected
    validation = {}
    reserved = []
    for room in sorted({records[i].board_room for i in primary_fold.val}):
        selected = train.get(room)
        if selected is None:
            selected = select_empty(records, primary_fold.val, room)
            if selected is not None:
                # Do this BEFORE shaping or scoring any validation windows.
                reserved.extend(i for i in primary_fold.val if records[i].session == records[selected].session)
        if selected is not None:
            validation[room] = selected
    reserved = sorted(set(reserved))
    fold = replace(primary_fold, train=primary_fold.train.copy(),
                   val=[i for i in primary_fold.val if i not in reserved], test=primary_fold.test.copy(),
                   calibration=primary_fold.calibration.copy(),
                   calibration_reserved=sorted(set(primary_fold.calibration_reserved + reserved)))
    plan = ReferencePlan(fold, train, validation, primary_fold.calibration.copy(), reserved)
    assert_reference_safe(records, plan)
    return plan


def reference_windows(records, plan, arrays, owners):
    """Shapes use only the selected calibration's normalized amplitude windows.

    A-ref = plain 11 + amplitude residual 8; B-ref = plain32 + residual32.
    No jitter reference subtraction, no re-normalization of the concatenation.
    """
    assert_reference_safe(records, plan)
    output, audits = {}, {}
    for representation, channels in (("A", 8), ("B", 32)):
        plain = arrays[representation]
        shapes = {}
        for ri in set(plan.train.values()) | set(plan.validation.values()) | set(plan.test.values()):
            windows = plain[owners == ri]
            if len(windows):
                shapes[ri] = windows[:, :, :channels].mean(axis=(0, 1), dtype=np.float64).astype(np.float32)
        parts, report = {}, {}
        for split, mapping in (("train", plan.train), ("val", plan.validation), ("test", plan.test)):
            candidates = np.flatnonzero(np.isin(owners, getattr(plan.fold, split)))
            kept = [i for i in candidates if mapping.get(records[owners[i]].board_room) in shapes]
            kept_set = set(kept)
            indices = np.asarray(kept, int)
            references = np.asarray([shapes[mapping[records[owners[i]].board_room]] for i in indices], np.float32).reshape(-1, channels)
            residual = plain[indices, :, :channels] - references[:, None, :]
            parts[split] = {"indices": indices, "plain": plain[indices], "reference": np.concatenate([plain[indices], residual], axis=2)}
            report[split] = {"candidate_windows": len(candidates), "supported_windows": len(indices),
                             "dropped_windows": len(candidates) - len(indices),
                             "dropped_recordings": sorted({records[owners[i]].id for i in candidates if i not in kept_set}),
                             "references": {room: records[ri].id for room, ri in mapping.items()},
                             "reference_windows": {records[ri].id: int((owners == ri).sum()) for ri in set(mapping.values())}}
        output[representation] = parts
        audits[representation] = report
    return output, audits

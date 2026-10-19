"""Session/time negative controls. Their binary labels are NEVER occupancy."""
from dataclasses import dataclass, replace
import json

import numpy as np

from .splits import Fold, assert_disjoint


@dataclass
class Control:
    name: str
    records: list
    folds: list
    labels: dict
    class_names: tuple
    notes: str


def binary_auc(y, score):
    """Rank AUC with exact average ranks for ties, without sklearn/scipy."""
    y, score = np.asarray(y, int), np.asarray(score, float)
    if y.shape != score.shape or not np.isfinite(score).all() or not np.isin(y, [0, 1]).all():
        raise ValueError("invalid binary AUC inputs")
    positives, negatives = int(y.sum()), int((y == 0).sum())
    if not positives or not negatives:
        return None
    _, inverse, counts = np.unique(score, return_inverse=True, return_counts=True)
    last_rank = np.cumsum(counts)
    average_rank = last_rank - (counts - 1) / 2
    return float((average_rank[inverse][y == 1].sum() - positives * (positives + 1) / 2) / (positives * negatives))


def _session_loso(records, labels, prefix):
    folds = []
    sessions = sorted({records[i].session for i in labels})
    for session in sessions:
        test = [i for i in labels if records[i].session == session]
        remaining = [i for i in labels if i not in test]
        validation_sessions = set()
        for label in (0, 1):
            candidates = sorted({records[i].session for i in remaining if labels[i] == label})
            if len(candidates) < 2:
                raise ValueError("session LOSO needs >=2 remaining sessions per class for train/validation")
            validation_sessions.add(candidates[0])
        val = [i for i in remaining if records[i].session in validation_sessions]
        train = [i for i in remaining if i not in val]
        fold = Fold(f"{prefix}_{session.split('/')[-1]}", train, val, test, {}, [])
        assert_disjoint(records, fold)
        folds.append(fold)
    return folds


def build_controls(records, data_root):
    controls = []
    empty_labels = {}
    for i, r in enumerate(records):
        if r.dataset == "buet" and r.label == 0:
            number = int(r.session.rsplit("_", 1)[1])
            if number != 5:
                empty_labels[i] = int(number >= 6)
    grouped = [replace(r, group=r.session) for r in records]
    controls.append(Control("buet_empty_time", grouped, _session_loso(grouped, empty_labels, "empty_loso"), empty_labels,
                            ("empty_01_to_04", "empty_06_to_09"),
                            "Drop empty_05; RX pairs together. Validation holds the first remaining session of EACH binary class. "
                            "Each session tests once; individual folds have one test class, so per-fold AUC is null. "
                            "Both labels are actually empty; only temporal/session drift is being classified."))
    stand_labels = {}
    for i, r in enumerate(records):
        if r.dataset != "buet" or r.label != 1:
            continue
        activity = r.session.split("_", 1)[1]
        if activity in ("stand_center", "stand_txside", "stand_left", "stand_right", "stand_rxside"):
            stand_labels[i] = int(activity not in ("stand_center", "stand_txside"))
    subjects = sorted({records[i].group for i in stand_labels})
    folds = []
    for k, subject in enumerate(subjects):
        validation = subjects[(k + 1) % len(subjects)]
        fold = Fold(f"stand_loso_{subject}", [i for i in stand_labels if records[i].group not in (subject, validation)],
                    [i for i in stand_labels if records[i].group == validation],
                    [i for i in stand_labels if records[i].group == subject], {}, [])
        assert_disjoint(records, fold)
        folds.append(fold)
    controls.append(Control("buet_stand_block", records, folds, stand_labels, ("center_txside", "left_right_rxside"),
                            "Both classes are standing people. Capture block AND standing position differ, so this control "
                            "cannot isolate time drift from geometry. Subject-held-out validation uses the next subject."))
    catalogue = json.loads((data_root / "espectre/data/dataset_info.json").read_text(encoding="utf-8"))
    dates = {e["filename"]: e.get("collected_at", "")[:10] for e in catalogue["files"]["empty"]
             if not e.get("exclude") and e.get("dataset_role") != "exclude"}
    devices = {}
    for i, r in enumerate(records):
        if r.dataset == "espectre" and r.label == 0:
            date = dates.get(r.path.name)
            if not date:
                raise ValueError(f"missing capture date for {r.id}")
            devices.setdefault(r.receiver, {}).setdefault(date, []).append(i)
    eligible = {d: v for d, v in devices.items() if len(v) >= 2}
    labels = {}
    for dates_for_device in eligible.values():
        days = sorted(dates_for_device)
        for day in days:
            # Earliest vs ALL later dates: no eligible device's later captures are discarded.
            labels.update({i: int(day != days[0]) for i in dates_for_device[day]})
    device_records = [replace(r, group=r.receiver) for r in records]
    folds = []
    device_ids = sorted(eligible)
    if len(device_ids) >= 3:
        for k, device in enumerate(device_ids):
            validation = device_ids[(k + 1) % len(device_ids)]
            fold = Fold(f"empty_device_{k + 1:02}", [i for i in labels if records[i].receiver not in (device, validation)],
                        [i for i in labels if records[i].receiver == validation],
                        [i for i in labels if records[i].receiver == device], {}, [])
            assert_disjoint(device_records, fold)
            folds.append(fold)
    controls.append(Control("espectre_empty_date", device_records, folds, labels, ("earliest_date", "later_dates"),
                            "Only devices with >=2 distinct calendar dates; exclude flags respected. Leave-one-device-out; "
                            "next device is validation. Earliest date versus all later dates per device. "
                            "Some devices also change rooms across dates: this measures date/session/room drift jointly, "
                            "not time drift alone. <3 eligible devices makes this protocol unsupported."))
    return controls

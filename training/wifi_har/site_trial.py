"""Operator-labelled site trials; development diagnostics, never vacancy qualification.

Board -> server offset is min(receivedAt - timeMs), separately for each boot,
using ALL protocol packets (including duplicates). Under a constant uptime clock
and nonnegative delivery delay its mapping error is <= the minimum observed post
latency. Browser/server clock skew is NOT measurable in this export: synchronise
the recording computer clock. Missing boot ids form one legacy epoch; ambiguous
legacy resets are refused rather than silently assigning labels across a reboot.

A: report-only make_windows logic, 50 reports in 10 s, 2.5 s stride, <=400 ms
gaps, after boot warmup (5 s), confined to one truth segment and boot. A25: at
most one view per post, newest <=25 unique reports, same continuity rules. Short
4 s posts are zero padded for storage ONLY, with an explicit mask; training and
prediction slice away padding. Coverage always means observed 200 ms report
support / nominal duration (10 s for windows), never an imputed empty interval.
"""
from __future__ import annotations

import argparse
from bisect import bisect_right
from collections import Counter
from dataclasses import dataclass, field
import hashlib
import json
import math
from pathlib import Path

import numpy as np

from .controls import binary_auc
from .data import normalize_window

MAX_BYTES = 8 * 1024 * 1024
CLASSES = ("background", "walking", "still", "empty")
TRUTHS = (*CLASSES, "unknown")
STATES = ("NO PRESENCE", "PRESENCE", "MOTION", "HIGH MOTION", "SIGNAL LOST", "CALIBRATING", "UNCALIBRATED", "READY")
HEURISTIC_CLASSES = ("walking", "occupied-still", "empty")
TRAINING = {"logistic_epochs": 20, "cnn_epochs": 6, "seeds": [17],
            "lr": 0.003, "batch_size": 128, "epoch_windows": 1536,
            "selection": "fixed final epoch; no validation/test tuning", "threads": 8}


def _number(value, nullable=False):
    return (nullable and value is None) or (type(value) in (int, float) and math.isfinite(value))


def _integer(value, minimum=0):
    return type(value) is int and minimum <= value <= 2**53 - 1


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _reject_constant(_):
    raise ValueError("non-finite JSON number")


def _packet(line):
    line = line.strip()
    if not line.startswith("{"):
        return None  # Firmware diagnostic logs are not protocol packets.
    _require(len(line.encode("utf-8")) <= 2048, "protocol line exceeds 2048 bytes")
    p = json.loads(line, parse_constant=_reject_constant)
    _require(isinstance(p, dict), "invalid protocol packet")
    kind = p.get("type")
    if isinstance(kind, str) and kind not in ("hello", "status", "csi_features"):
        return None  # Forward-compatible protocol types, as in the TS parser.
    _require(kind in ("hello", "status", "csi_features") and type(p.get("protocolVersion")) is int
             and p["protocolVersion"] == 1, "invalid protocol type/version")
    _require(_integer(p.get("seq")) and _integer(p.get("timeMs")), "invalid sequence/uptime")
    _require("boot" not in p or _integer(p["boot"]), "invalid boot id")
    if kind == "hello":
        _require(p.get("chip") == "ESP32-C6" and isinstance(p.get("firmwareVersion"), str)
                 and _integer(p.get("bins"), 1) and p["bins"] <= 64, "invalid hello packet")
        return p
    if kind == "status":
        _require(p.get("wifi") in ("connected", "connecting", "disconnected", "unconfigured")
                 and type(p.get("rssi")) is int and -120 <= p["rssi"] <= 0
                 and _integer(p.get("channel")) and p["channel"] <= 14
                 and type(p.get("csiEnabled")) is bool and isinstance(p.get("firmwareVersion"), str)
                 and _integer(p.get("csiPackets")) and _integer(p.get("dropped")), "invalid status packet")
        return p
    for name in ("csiPackets", "windowPackets", "dropped", "channel", "csiLen"):
        _require(_integer(p.get(name), 1 if name in ("windowPackets", "channel", "csiLen") else 0),
                 f"invalid CSI {name}")
    _require(p["channel"] <= 14 and type(p.get("rssi")) is int and -120 <= p["rssi"] <= 0,
             "invalid CSI channel/RSSI")
    _require(isinstance(p.get("amplitude"), list) and len(p["amplitude"]) == 8
             and all(_integer(v) and v <= 65535 for v in p["amplitude"]),
             "representation A requires eight integer amplitude bins")
    for name in ("pps", "amplitudeMean", "amplitudeVariance", "jitter", "jitterSlow"):
        if name in p:
            _require(_number(p[name]) and 0 <= p[name] <= (2 if name.startswith("jitter") else 1e9),
                     f"invalid CSI {name}")
    return p


@dataclass
class Window:
    trial_id: str
    segment: int
    label: str
    start_ms: float
    end_ms: float
    coverage: float
    x: np.ndarray = field(repr=False)
    valid_reports: int = 50
    post: int = -1

    def metadata(self):
        return {k: v for k, v in vars(self).items() if k != "x"}


@dataclass
class SiteTrial:
    id: str
    data: dict = field(repr=False)
    marks: list = field(repr=False)
    segments: list
    reports: list = field(repr=False)
    offsets: dict
    duplicates: int
    outside: int
    views: dict = field(default_factory=lambda: {"A": [], "A25": []}, repr=False)

    def label_at(self, at):
        """Latest mark, TS scorer guards, and completed-trial bounds."""
        if not self.data["startedAt"] <= at <= self.data["endedAt"]:
            return None
        i = bisect_right([m["at"] for m in self.marks], at) - 1
        if i < 0:
            return None
        mark = self.marks[i]
        if mark["truth"] == "unknown" or at - mark["at"] < (130000 if mark["truth"] == "still" else 10000):
            return None
        return mark["segment"], mark["truth"]


def load_trial(path):
    """Bounded read and strict usable shape; errors never echo input/secrets."""
    with Path(path).open("rb") as stream:
        raw = stream.read(MAX_BYTES + 1)
    _require(len(raw) <= MAX_BYTES, "trial exceeds 8 MiB")
    try:
        data = json.loads(raw.decode("utf-8"), parse_constant=_reject_constant)
    except (ValueError, UnicodeError) as exc:
        raise ValueError("malformed trial JSON") from exc
    _require(isinstance(data, dict), "trial must be an object")
    _require(type(data.get("version")) is int and data["version"] == 1
             and data.get("truthSource") == "operator", "expected version 1 operator trial")
    _require(isinstance(data.get("device"), str) and bool(data["device"]), "missing trial device")
    _require(_number(data.get("startedAt")) and _number(data.get("endedAt"))
             and 0 <= data["startedAt"] < data["endedAt"], "expected completed trial bounds")
    for key in ("marks", "observations", "batches"):
        _require(isinstance(data.get(key), list), f"missing trial {key} array")
    for m in data["marks"]:
        _require(isinstance(m, dict) and _number(m.get("at")) and m.get("truth") in TRUTHS,
                 "invalid truth mark")
        # An empty mark can be scheduled 15 s after the operator stops recording.
        _require(data["startedAt"] <= m["at"] <= data["endedAt"] + 15000, "mark outside trial")
    for o in data["observations"]:
        _require(isinstance(o, dict) and all(k in o for k in
                 ("updatedAt", "sensedAt", "state", "presence", "motion", "calibrated", "emptyReferenceAt")),
                 "invalid observation shape")
        _require(all(_number(o[k], nullable=True) for k in ("updatedAt", "sensedAt", "emptyReferenceAt"))
                 and _number(o["motion"]) and type(o["calibrated"]) is bool
                 and type(o["presence"]) is bool and (o["state"] is None or o["state"] in STATES),
                 "invalid observation fields")
    for b in data["batches"]:
        _require(isinstance(b, dict) and _integer(b.get("id")) and _number(b.get("receivedAt"))
                 and isinstance(b.get("lines"), list) and all(isinstance(v, str) for v in b["lines"]),
                 "invalid batch shape")

    # Stable timestamp ordering makes scheduled empty marks and same-time clicks deterministic.
    marks, segments = [], []
    for m in sorted(data["marks"], key=lambda m: m["at"]):
        if not segments or segments[-1]["label"] != m["truth"]:
            if segments:
                segments[-1]["end_ms"] = m["at"]
            segments.append({"index": len(segments), "label": m["truth"], "start_ms": m["at"],
                             "end_ms": data["endedAt"]})
        marks.append({**m, "segment": len(segments) - 1})
    trial = SiteTrial(hashlib.sha256(raw).hexdigest(), data, marks, segments, [], {}, 0, 0)
    seen, unique, legacy_last = set(), [], None
    for post, batch in sorted(enumerate(data["batches"]), key=lambda item: item[1]["receivedAt"]):
        for line in batch["lines"]:
            try:
                p = _packet(line)
            except (ValueError, TypeError, KeyError) as exc:
                raise ValueError("invalid protocol line in trial") from exc
            if p is None:
                continue
            boot = p.get("boot")
            trial.offsets[boot] = min(trial.offsets.get(boot, math.inf), batch["receivedAt"] - p["timeMs"])
            if p["type"] != "csi_features":
                continue
            key = (boot, p["seq"], p["timeMs"])
            if key in seen:
                trial.duplicates += 1
                continue
            seen.add(key)
            if boot is None:
                if legacy_last and p["seq"] < legacy_last["seq"] and p["timeMs"] < legacy_last["timeMs"]:
                    raise ValueError("ambiguous legacy reboot/backlog without boot id; record separate trials")
                legacy_last = p
            unique.append({"packet": p, "boot": boot, "post": post})
    for r in unique:
        r["at"] = r["packet"]["timeMs"] + trial.offsets[r["boot"]]
        if not data["startedAt"] <= r["at"] <= data["endedAt"]:
            trial.outside += 1
            continue
        assigned = trial.label_at(r["at"])
        r["segment"], r["label"] = assigned if assigned else (-1, "unknown")
        trial.reports.append(r)
    trial.reports.sort(key=lambda r: (r["at"], r["packet"]["seq"]))
    trial.views = make_site_windows(trial)
    return trial


def _features(reports):
    return np.asarray([[*np.log1p(r["packet"]["amplitude"]), r["packet"].get("jitter", 0),
                        r["packet"].get("jitterSlow", 0), float("jitterSlow" in r["packet"])]
                       for r in reports], dtype=np.float32)


def _continuous(reports):
    steps = np.diff([r["packet"]["timeMs"] for r in reports])
    return bool(np.all((steps > 0) & (steps <= 400)))


def _window_starts(times, origin):
    """Enumerate the T1 grid only where 50 reports can exist, not across gaps.

    A bounded JSON file can still contain a huge uptime jump; never allocate a
    dense arange over that missing time. Candidate counts stay report bounded.
    """
    steps = np.diff(times)
    boundaries = [0, *(np.flatnonzero((steps <= 0) | (steps > 400)) + 1).tolist(), len(times)]
    for lo, hi in zip(boundaries[:-1], boundaries[1:], strict=True):
        if hi - lo < 50:
            continue
        lower = max(times[lo], origin + 5000)
        start = origin + 5000 + math.ceil((lower - origin - 5000) / 2500) * 2500
        upper = min(times[-1] - 10000, times[hi - 50])
        yield from np.arange(start, upper + 1, 2500)


def make_site_windows(trial):
    views = {"A": [], "A25": []}
    groups = {}
    for r in trial.reports:
        if r["segment"] >= 0:
            groups.setdefault((r["segment"], r["boot"]), []).append(r)
    for (segment, boot), reports in groups.items():
        times = np.asarray([r["at"] for r in reports])
        raw = _features(reports)
        origin = trial.offsets[boot]
        # Same boot-clock 5 s warmup and 2.5 s grid as make_windows. Segment
        # boundary cuts the grid; no new reference/normalisation fit is made.
        for at in _window_starts(times, origin):
            i = int(np.searchsorted(times, at))
            block = reports[i:i + 50]
            if len(block) != 50 or block[-1]["at"] >= at + 10000 or not _continuous(block):
                continue
            views["A"].append(Window(trial.id, segment, block[0]["label"], float(at), float(at + 10000),
                                     _observed_ms(block, at, at + 10000) / 10000,
                                     normalize_window(raw[i:i + 50], 8)))
    posts = {}
    for r in trial.reports:
        posts.setdefault(r["post"], []).append(r)
    for post, reports in posts.items():
        block = reports[-25:]
        if len(block) < 6 or block[0]["segment"] < 0 or len({(r["segment"], r["boot"]) for r in block}) != 1:
            continue
        if block[0]["packet"]["timeMs"] < 5000 or not _continuous(block):
            continue
        end = block[-1]["at"] + 200
        if end > min(trial.segments[block[0]["segment"]]["end_ms"], trial.data["endedAt"]):
            continue
        values = normalize_window(_features(block), 8)
        x = np.zeros((25, 11), dtype=np.float32)
        x[:len(block)] = values
        views["A25"].append(Window(trial.id, block[0]["segment"], block[0]["label"], block[0]["at"],
                                   end, _observed_ms(block, block[0]["at"], end) / 10000, x, len(block), post))
    return views


def _observed_ms(reports, start, end):
    """Union of nominal report supports, clipped to the interval, no gap fill."""
    total, previous = 0.0, start
    for r in sorted(reports, key=lambda r: r["at"]):
        left, right = max(start, r["at"]), min(end, r["at"] + 200)
        total += max(0, right - max(left, previous))
        previous = max(previous, right)
    return total


def trial_inventory(trial):
    data, reports = trial.data, trial.reports
    background = next((s for s in trial.segments if s["label"] == "background"), None)
    reference = [r for r in reports if background and r["segment"] == background["index"]]

    def shape(rows):
        values = np.asarray([r["packet"]["amplitude"] for r in rows], float).mean(0)
        return values / max(float(values.mean()), 1e-6)

    ref_shape = shape(reference) if reference else None
    summaries = []
    for s in trial.segments:
        rows = [r for r in reports if r["segment"] == s["index"]]
        start, end = s["start_ms"], min(s["end_ms"], data["endedAt"])
        summaries.append({**s, "seconds": max(0, end - start) / 1000, "eligible_reports": len(rows),
                          "observed_seconds_after_guards": _observed_ms(rows, start, end) / 1000,
                          "coverage": _observed_ms(rows, start, end) / (end - start) if end > start else None,
                          "windows": {v: sum(w.segment == s["index"] for w in ws) for v, ws in trial.views.items()},
                          "mean_jitter": _feature_mean(rows, "jitter"),
                          "mean_jitterSlow": _feature_mean(rows, "jitterSlow"),
                          "amplitude_shape_distance_to_first_background":
                          float(np.sqrt(np.mean((shape(rows) - ref_shape)**2))) if rows and ref_shape is not None else None})
    abab = {}
    for label in CLASSES:
        ids = [s["index"] for s in trial.segments if s["label"] == label and s["start_ms"] < data["endedAt"]]
        repeated = any(b - a >= 2 for a in ids for b in ids)
        abab[label] = {"segments": ids, "two_non_adjacent_segments": repeated,
                       "time_confounded": not repeated, "usable_segments":
                       [s["index"] for s in summaries if s["label"] == label and s["eligible_reports"]]}
    gaps = np.diff([r["at"] for r in reports])
    return {"trial_id": trial.id, "reports": len(reports), "duplicates_removed": trial.duplicates,
            "reports_outside_trial": trial.outside, "eligible_reports": sum(r["segment"] >= 0 for r in reports),
            "coverage": _observed_ms(reports, data["startedAt"], data["endedAt"]) / (data["endedAt"] - data["startedAt"]),
            "longest_gap_ms": float(gaps.max()) if len(gaps) else None,
            "boot_offsets_ms": {str(k) if k is not None else "legacy": v for k, v in trial.offsets.items()},
            "missing_boot_id": any(r["boot"] is None for r in reports),
            "posts": len(data["batches"]),
            "unique_reports_per_post": [sum(r["post"] == i for r in reports) for i in range(len(data["batches"]))],
            "A25_policy": "Newest <=25 unique reports per post, >=6 for AC5; one boot/segment, <=400 ms gaps, no padding used by models.",
            "classes_present": [c for c in CLASSES if any(r["label"] == c for r in reports)],
            "classes_marked": [c for c in CLASSES if any(s["label"] == c for s in trial.segments)],
            "abab": abab, "segments": summaries,
            "by_label": {c: {"seconds": sum(s["seconds"] for s in summaries if s["label"] == c),
                              "observed_seconds_after_guards": sum(s["observed_seconds_after_guards"] for s in summaries if s["label"] == c),
                              "windows": {v: sum(w.label == c for w in ws) for v, ws in trial.views.items()}}
                         for c in CLASSES}}


def _feature_mean(reports, name):
    values = [r["packet"][name] for r in reports if name in r["packet"]]
    return float(np.mean(values)) if values else None


def trial_folds(trials):
    """Whole-file hash groups only. A duplicate file must not create a fold."""
    ids = [t.id for t in trials]
    _require(len(set(ids)) == len(ids), "duplicate trial hash; cannot split copies of one trial")
    if len(ids) < 2:
        return []
    return [{"test": test, "train": [other for other in ids if other != test]} for test in ids]


def _confusion(actual, predicted, row_names, column_names):
    matrix = np.zeros((len(row_names), len(column_names)), dtype=int)
    for y, p in zip(actual, predicted, strict=True):
        matrix[row_names.index(y), column_names.index(p)] += 1
    return {"rows_truth": list(row_names), "columns_prediction": list(column_names), "matrix": matrix.tolist()}


def model_metrics(actual, predicted, still_scores):
    result = _confusion(actual, predicted, CLASSES, CLASSES)
    result["per_class_recall"] = {c: (sum(y == c and p == c for y, p in zip(actual, predicted, strict=True)) / actual.count(c)
                                     if actual.count(c) else None) for c in CLASSES}
    selected = [i for i, c in enumerate(actual) if c in ("background", "still")]
    result["background_vs_still_auc"] = binary_auc([actual[i] == "still" for i in selected],
                                                    [still_scores[i] for i in selected])
    result["samples"] = len(actual)
    return result


def heuristic_metrics(trial):
    actual, predicted, seen = [], [], set()
    excluded = Counter()
    for o in trial.data["observations"]:
        at = o["sensedAt"]
        if at is None or at in seen:
            excluded["missing_or_duplicate_time"] += 1
            continue
        seen.add(at)
        label = trial.label_at(at)
        if label is None:
            excluded["guard_unknown_or_outside"] += 1
            continue
        if not o["calibrated"] or o["state"] not in HEURISTIC_STATE:
            excluded["unusable"] += 1
            continue
        actual.append(label[1])
        predicted.append(HEURISTIC_STATE[o["state"]])
    result = _confusion(actual, predicted, CLASSES, HEURISTIC_CLASSES)
    # PRESENCE has no background/still discrimination. Do not manufacture a
    # fourth output or turn background into empty to obtain a square matrix.
    result.update(samples=len(actual), excluded=dict(excluded), unit="server sensedAt point samples",
                  per_class_recall={c: None if c in ("background", "still") or not actual.count(c)
                                    else sum(y == c and p == c for y, p in zip(actual, predicted, strict=True)) / actual.count(c)
                                    for c in CLASSES},
                  occupied_still_rate_by_truth={c: sum(y == c and p == "occupied-still" for y, p in zip(actual, predicted, strict=True)) / actual.count(c)
                                                if actual.count(c) else None for c in CLASSES},
                  background_vs_still_auc=None,
                  limitation="PRESENCE means occupied-still; no background/still class or still probability. Counts use point samples, not model windows.")
    return result


HEURISTIC_STATE = {"MOTION": "walking", "HIGH MOTION": "walking", "PRESENCE": "occupied-still", "NO PRESENCE": "empty"}


def _fit_predict(kind, train, test, classes):
    """T1 architectures/augmentation/optimizer, fixed epochs, no held-out fitting.

    T1 fit() chooses checkpoints on validation; with only two trials there is
    no third independent validation trial. Use its fixed schedule and FINAL
    epoch here instead. Never feed the test trial to early stopping.
    """
    import torch
    from .models import Classifier, augment

    torch.set_num_threads(TRAINING["threads"])
    torch.manual_seed(TRAINING["seeds"][0])
    model = Classifier(kind, 11, len(classes), hz=5)
    optimizer = torch.optim.AdamW(model.parameters(), lr=TRAINING["lr"], weight_decay=0.01)
    labels = torch.tensor([classes.index(w.label) for w in train], dtype=torch.long)
    counts = torch.bincount(labels, minlength=len(classes))
    loss_fn = torch.nn.CrossEntropyLoss(weight=counts.sum() / (len(classes) * counts.float()))
    epochs = TRAINING[f"{kind}_epochs"]
    for epoch in range(epochs):
        model.train()
        multiplier = min(1.0, (epoch + 1) / 2) * 0.5 * (1 + math.cos(math.pi * max(0, epoch - 1) / max(1, epochs - 1)))
        for group in optimizer.param_groups:
            group["lr"] = TRAINING["lr"] * multiplier
        order = torch.randperm(len(train))[:TRAINING["epoch_windows"]].tolist()
        # Group by true length so padding cannot affect FFT, quantiles or CNN.
        for n in sorted({w.valid_reports for w in train}):
            indices = [i for i in order if train[i].valid_reports == n]
            for j in range(0, len(indices), TRAINING["batch_size"]):
                ii = indices[j:j + TRAINING["batch_size"]]
                x = torch.from_numpy(np.stack([train[i].x[:n] for i in ii]))
                optimizer.zero_grad(set_to_none=True)
                loss_fn(model(augment(x, True, 8)), labels[ii]).backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
    model.eval()
    probabilities = np.zeros((len(test), len(classes)), dtype=np.float32)
    with torch.inference_mode():
        for n in sorted({w.valid_reports for w in test}):
            indices = [i for i, w in enumerate(test) if w.valid_reports == n]
            for j in range(0, len(indices), 256):
                ii = indices[j:j + 256]
                x = torch.from_numpy(np.stack([test[i].x[:n] for i in ii]))
                probabilities[ii] = model(x).softmax(1).numpy()
    return probabilities


def evaluate_trials(trials, predictor=None):
    """A fold lacking a test class in training is explicitly unscorable."""
    predictor = predictor or _fit_predict
    results = []
    for fold in trial_folds(trials):
        held = next(t for t in trials if t.id == fold["test"])
        result = {**fold, "heuristic": heuristic_metrics(held), "models": []}
        for view in ("A", "A25"):
            train = [w for t in trials if t.id in fold["train"] for w in t.views[view]]
            test = held.views[view]
            classes = tuple(c for c in CLASSES if any(w.label == c for w in train))
            missing = sorted({w.label for w in test} - set(classes))
            if len(classes) < 2 or not test or missing:
                result["models"].append({"view": view, "skipped": "insufficient training/test support",
                                         "training_classes": classes, "missing_training_classes": missing,
                                         "train_windows": len(train), "test_windows": len(test)})
                continue
            for kind in ("logistic", "cnn"):
                probability = predictor(kind, train, test, classes)
                _require(probability.shape == (len(test), len(classes)) and np.isfinite(probability).all(),
                         "invalid model probabilities")
                predicted = [classes[i] for i in probability.argmax(1)]
                still = probability[:, classes.index("still")].tolist() if "still" in classes else [0.0] * len(test)
                measured = model_metrics([w.label for w in test], predicted, still)
                if "still" not in classes:
                    measured["background_vs_still_auc"] = None
                result["models"].append({"view": view, "model": kind, "training_classes": classes,
                                         "train_windows": len(train), "test_windows": len(test), "metrics": measured})
        results.append(result)
    return results


def write_outputs(trials, out):
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    metadata = {}
    for view, length in (("A", 50), ("A25", 25)):
        windows = [w for t in trials for w in t.views[view]]
        x = np.stack([w.x for w in windows]) if windows else np.empty((0, length, 11), np.float32)
        valid = np.asarray([w.valid_reports for w in windows], dtype=np.int64)
        np.savez_compressed(out / f"{view}.npz", x=x, valid_reports=valid,
                            mask=np.arange(length)[None, :] < valid[:, None],
                            trial_id=np.asarray([w.trial_id for w in windows], dtype="U64"),
                            segment=np.asarray([w.segment for w in windows], dtype=np.int64),
                            label=np.asarray([w.label for w in windows], dtype="U10"),
                            coverage=np.asarray([w.coverage for w in windows]),
                            start_ms=np.asarray([w.start_ms for w in windows]),
                            end_ms=np.asarray([w.end_ms for w in windows]),
                            post=np.asarray([w.post for w in windows], dtype=np.int64))
        metadata[view] = [w.metadata() for w in windows]
    return metadata


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trials", type=Path, nargs="+")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        trials = [load_trial(path) for path in args.trials]
        trial_folds(trials)  # Reject duplicate files before creating artifacts.
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    summary = {"task": "WIFI-V3-T2", "classes": CLASSES, "training": TRAINING,
               "evaluation_status": "leave-one-TRIAL-out development evaluation" if len(trials) >= 2 else
               "No train/test evaluation is possible with one trial; descriptive only, never an accuracy.",
               "limitations": ["Browser/server clock skew is unmeasured; synchronise clocks before recording.",
                               "Overlapping windows are correlated; whole trial hashes define folds.",
                               "ABAB is a time-confound warning, not proof of causal separability.",
                               "Background is occupied, never empty; other people's movement prevents isolating one person.",
                               "A25 uses <=25 real reports per post; padding is storage only. Coverage denominator is 10 s.",
                               "One seed and fixed epochs; limited-data diagnostic, no vacancy qualification or promotion."],
               "feature_summary_definition": "After guards only; missing jitter stays null. Amplitude shape is mean raw power per bin divided by its eight-bin mean; distance is RMS to first background segment. Descriptive, never used as a model reference.",
               "inventory": [trial_inventory(t) for t in trials]}
    print(json.dumps(summary, ensure_ascii=False, indent=2, allow_nan=False), flush=True)
    summary["windows"] = write_outputs(trials, args.out)
    summary["evaluation"] = evaluate_trials(trials) if len(trials) >= 2 else []
    (args.out / "report.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    if summary["evaluation"]:
        print(json.dumps({"evaluation": summary["evaluation"]}, ensure_ascii=False, indent=2, allow_nan=False))
    print(f"Wrote A.npz, A25.npz and report.json to {args.out}")


if __name__ == "__main__":
    main()

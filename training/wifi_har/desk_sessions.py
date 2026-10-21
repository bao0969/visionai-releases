"""USB desk weak-label development evaluation, never vacancy validation.

python -m training.wifi_har.desk_sessions <capture-dir> --out <result-dir>
Only reads serial-*.jsonl and desk-*.jsonl. No recorder/serial dependency.
"""
from __future__ import annotations

import argparse
from bisect import bisect_right
from collections import Counter, defaultdict
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta, timezone
import json
import math
from pathlib import Path
import subprocess
import tempfile

import numpy as np

from .controls import binary_auc
from .data import ROOT, normalize_window
from .site_trial import _continuous, _features, _integer, _packet, _reject_constant, _require, _window_starts

CLASSES = ("locked_away", "desk_present")  # Positive class is desk_present in both pairs.
PAIRS = {"primary": CLASSES, "secondary": ("idle_long", "desk_present")}
SCORED_LABELS = ("desk_present", "locked_away", "idle_long")
LABELS = (*SCORED_LABELS, "ambiguous", "unlabelled")
BLOCK_MS = 30 * 60 * 1000
EMBARGO_MS = 10 * 60 * 1000
TRAINING = {"logistic_epochs": 20, "cnn_epochs": 6, "seeds": [17, 29, 43],
            "lr": 0.003, "batch_size": 128, "epoch_windows": 1536, "threads": 8,
            "selection": "fixed final epoch; no validation/test tuning"}
SHUFFLE_SEEDS = (101, 211, 307, 401, 503, 601, 701, 809, 907, 1009)
LIMITATIONS = [
    "Weak desk-activity labels, one site, one board; not stationary-person validation; no vacancy claim.",
    "Recent input includes typing micro-motion; desk_present is weak evidence of a person, not a stationary label.",
    "locked_away means the desk user likely left, while others may remain. The recorder treats OpenInputDesktop failure as locked, so access failures can create locked_away labels.",
    "idle_long is unlocked long idle: it mixes leaving and sitting still reading. It is descriptive and a separate secondary comparison, never merged with locked_away.",
    "Firmware 0.6.0 has no boot id: counter resets infer boots; an old replay run and identical reboot are indistinguishable; a final known pair is deduplicated without evidence of continued reset.",
    "Clock mapping assumes nonnegative USB latency and a constant board/host offset per boot; drift and host clock jumps are unmeasured.",
    "Overlapping windows and long segments are dependent; a block embargo does not guarantee independent visits.",
    "Heuristic replay is causal online adaptation on the entire stream, including test blocks; it uses no desk labels.",
    "Time-only and shuffle checks are necessary diagnostics, never causal proof or a production promotion gate by themselves.",
]


@dataclass
class Segment:
    index: int
    label: str
    start_ms: int
    end_ms: int
    guard_until_ms: int

    @property
    def eligible_ms(self):
        return self.guard_until_ms


@dataclass
class Window:
    segment: int
    boot: int
    label: str
    start_ms: float
    end_ms: float
    x: np.ndarray = field(repr=False)

    @property
    def block(self):
        return int(self.start_ms // BLOCK_MS)


@dataclass
class Capture:
    reports: list
    desk: list
    segments: list
    offsets: dict
    diagnostics: dict
    windows: list = field(default_factory=list)
    present_idle_s: float = 120.0


def _jsonl(paths, diagnostics):
    """Read complete lines only; an in-progress final write is counted, not used.

    Fail on malformed complete rows, without echoing input or credentials.
    File order is chronological hourly naming; host order is checked separately.
    """
    for path in paths:
        with path.open("rb") as stream:
            while True:
                raw = stream.readline(8193)
                if not raw:
                    break
                _require(len(raw) <= 8192, "recorder line exceeds 8 KiB")
                if not raw.endswith(b"\n"):
                    diagnostics["incomplete_tail_lines"] += 1
                    break
                try:
                    row = json.loads(raw, parse_constant=_reject_constant)
                except (ValueError, UnicodeError) as exc:
                    raise ValueError("malformed recorder JSON line") from exc
                _require(isinstance(row, dict) and _integer(row.get("host"), 1), "invalid recorder host timestamp")
                yield row


def desk_label(sample, present_idle_s=120.0):
    if sample["locked"]:
        return "locked_away"
    if sample["idleMs"] >= 600000:
        return "idle_long"
    return "desk_present" if sample["idleMs"] < present_idle_s * 1000 else "ambiguous"


def desk_segments(samples, start, end, present_idle_s=120.0):
    """Maximal raw-label runs, including stale gaps; expiry is at age >3000 ms.

    Recorder and mapped clocks are integer milliseconds, hence +3001 gives the
    exact inclusive <=3 s earlier-sample rule. Repeated samples never reset guards.
    """
    events = [(min(start, samples[0]["host"]), "unlabelled")]
    for i, sample in enumerate(samples):
        events.append((sample["host"], desk_label(sample, present_idle_s)))
        expiry = sample["host"] + 3001
        if i + 1 == len(samples) or samples[i + 1]["host"] >= expiry:
            events.append((expiry, "unlabelled"))
    runs = []
    for at, label in sorted(events, key=lambda e: e[0]):
        if runs and at == runs[-1][0]:
            runs[-1] = (at, label)
        elif not runs or label != runs[-1][1]:
            runs.append((at, label))
    # Collapsing coincident events can leave adjacent identical labels.
    merged = []
    for event in runs:
        if not merged or event[1] != merged[-1][1]:
            merged.append(event)
    result = []
    last_physical, arrival_until = "unlabelled", None
    for i, (at, label) in enumerate(merged):
        stop = merged[i + 1][0] if i + 1 < len(merged) else max(end, at + 1)
        guard = at
        if label == "desk_present":
            # Ambiguous idle is not an observed departure. Remember the last
            # meaningful label across it, carrying (never restarting) an arrival
            # guard if a brief stale interval interrupts its first 30 seconds.
            if last_physical in ("locked_away", "idle_long", "unlabelled"):
                arrival_until = at + 30000
            guard = max(at, arrival_until if arrival_until is not None else at)
        elif label == "locked_away":
            guard = at + 120000
        if label != "ambiguous":
            last_physical = label
        result.append(Segment(len(result), label, at, stop, guard))
    return result


def label_at(segments, at, starts=None):
    index = bisect_right(starts if starts is not None else [s.start_ms for s in segments], at) - 1
    if index < 0 or at >= segments[index].end_ms:
        return -1, "unlabelled", False
    s = segments[index]
    return s.index, s.label, s.label in SCORED_LABELS and at >= s.eligible_ms


def _serial_packets(paths, diagnostics):
    previous_host = None
    for row in _jsonl(paths, diagnostics):
        _require(isinstance(row.get("line"), str), "invalid serial wrapper")
        _require(previous_host is None or row["host"] >= previous_host, "serial host clock moved backwards")
        previous_host = row["host"]
        try:
            p = _packet(row["line"])
        except (ValueError, TypeError, KeyError) as exc:
            raise ValueError("invalid captured protocol line") from exc
        if p is None:
            diagnostics["ignored_protocol_lines"] += 1
        else:
            yield row["host"], p


def load_capture(folder, present_idle_s=120.0):
    _require(type(present_idle_s) in (int, float) and math.isfinite(present_idle_s)
             and 0 < present_idle_s <= 600, "present idle seconds must be finite and in (0, 600]")
    folder = Path(folder)
    diagnostics = Counter()
    serial_paths, desk_paths = sorted(folder.glob("serial-*.jsonl")), sorted(folder.glob("desk-*.jsonl"))
    _require(serial_paths and desk_paths, "both serial-*.jsonl and desk-*.jsonl are required")
    samples = []
    for row in _jsonl(desk_paths, diagnostics):
        _require(_integer(row.get("idleMs")) and type(row.get("locked")) is bool, "invalid desk sample")
        _require(not samples or row["host"] >= samples[-1]["host"], "desk host clock moved backwards")
        sample = {k: row[k] for k in ("host", "idleMs", "locked")}
        if samples and sample["host"] == samples[-1]["host"]:
            _require(sample == samples[-1], "conflicting desk samples at the same timestamp")
            diagnostics["desk_duplicates"] += 1
        else:
            samples.append(sample)
    _require(samples, "no complete desk samples")
    offsets, reports, seen = {}, [], set()
    epoch, previous = 0, None
    packets = iter(_serial_packets(serial_paths, diagnostics))
    current = next(packets, None)
    while current is not None:
        following = next(packets, None)
        host, p = current
        current = following
        key = (p["seq"], p["timeMs"])
        explicit_change = previous is not None and p.get("boot") != previous.get("boot")
        regressed = previous is not None and p["seq"] < previous["seq"] and p["timeMs"] < previous["timeMs"]
        known_pair = p["type"] == "csi_features" and key in seen
        # A delayed single duplicate must not manufacture a reboot. For legacy
        # known pairs, require the next serial packet to continue below the old
        # high watermarks before inferring a reset. This also retains reused
        # early pairs in a real reboot. With no next packet, prefer deduplication.
        continuing_reset = regressed and following is not None and (
            following[1]["seq"] < previous["seq"] and following[1]["timeMs"] < previous["timeMs"])
        legacy = previous is not None and p.get("boot") is None and previous.get("boot") is None
        reset = explicit_change or (legacy and regressed and (not known_pair or continuing_reset))
        if known_pair and not reset:
            offsets[epoch] = min(offsets[epoch], host - p["timeMs"])
            diagnostics["duplicates_removed"] += 1
            continue
        if reset:
            epoch += 1
            seen = set()  # A new boot may legitimately repeat an earlier pair.
            diagnostics["reboots"] += 1
        elif previous is not None and p["timeMs"] < previous["timeMs"] and p["seq"] > previous["seq"]:
            epoch += 1  # millis wrap: a new clock mapping and window boundary, not a claimed reboot.
            seen = set()
            diagnostics["uptime_wraps"] += 1
        elif previous is not None and (p["seq"] < previous["seq"] or p["timeMs"] < previous["timeMs"]):
            raise ValueError("inconsistent serial counters; cannot infer clock epoch safely")
        offsets[epoch] = min(offsets.get(epoch, math.inf), host - p["timeMs"])
        if p["type"] == "csi_features":
            seen.add(key)
            reports.append({"boot": epoch, "packet": p})
        previous = p
    _require(reports, "no complete CSI reports")
    for r in reports:
        r["at"] = r["packet"]["timeMs"] + offsets[r["boot"]]
    _require(all(b["at"] > a["at"] for a, b in zip(reports[:-1], reports[1:], strict=True)),
             "mapped reports overlap or reverse; board/host clock mapping is unsafe")
    segments = desk_segments(samples, reports[0]["at"], reports[-1]["at"] + 200, present_idle_s)
    starts = [s.start_ms for s in segments]
    for r in reports:
        r["segment"], r["label"], r["eligible"] = label_at(segments, r["at"], starts)
    capture = Capture(reports, samples, segments, offsets, dict(diagnostics), present_idle_s=present_idle_s)
    capture.windows = make_windows(capture)
    return capture


def make_windows(capture):
    groups = defaultdict(list)
    for r in capture.reports:
        if r["eligible"]:
            groups[r["segment"], r["boot"]].append(r)
    windows = []
    for (segment, boot), rows in groups.items():
        times, features = np.asarray([r["at"] for r in rows]), _features(rows)
        bound = capture.segments[segment]
        # Reuse T1/T2 grid, 50 reports, gap rejection and scalar normalization.
        for at in _window_starts(times, capture.offsets[boot]):
            i = int(np.searchsorted(times, at))
            selected = rows[i:i + 50]
            if len(selected) != 50 or selected[-1]["at"] >= at + 10000 or not _continuous(selected):
                continue
            if at < bound.eligible_ms or at + 10000 > bound.end_ms:
                continue
            # Discard a window touching two wall-clock test blocks, rather than
            # letting one fold train on reports belonging to another test block.
            if int(at // BLOCK_MS) != int((at + 9999) // BLOCK_MS):
                continue
            windows.append(Window(segment, boot, bound.label, float(at), float(at + 10000),
                                  normalize_window(features[i:i + 50], 8)))
    return sorted(windows, key=lambda w: w.start_ms)


def block_folds(windows):
    """Half-open wall-clock blocks and embargo; exclude ANY overlap in training."""
    result = []
    for block in sorted({w.block for w in windows}):
        start, end = block * BLOCK_MS, (block + 1) * BLOCK_MS
        test = [i for i, w in enumerate(windows) if w.block == block]
        train = [i for i, w in enumerate(windows)
                 if w.end_ms <= start - EMBARGO_MS or w.start_ms >= end + EMBARGO_MS]
        shared = sorted({windows[i].segment for i in train} & {windows[i].segment for i in test})
        result.append({"block": block, "start_ms": start, "end_ms": end, "train": train, "test": test,
                       "shared_segments": shared,
                       "embargoed_windows": len(windows) - len(train) - len(test)})
    return result


def classification_metrics(actual, score, classes=CLASSES):
    actual, score = np.asarray(actual, int), np.asarray(score, float)
    _require(actual.shape == score.shape and np.isin(actual, [0, 1]).all()
             and np.isfinite(score).all() and ((score >= 0) & (score <= 1)).all(), "invalid binary predictions")
    predicted = (score >= 0.5).astype(int)
    matrix = np.zeros((2, 2), dtype=int)
    for y, p in zip(actual, predicted, strict=True):
        matrix[y, p] += 1
    return {"samples": len(actual), "auc": binary_auc(actual, score), "classes": classes,
            "confusion": matrix.tolist(), "recall": {c: float(matrix[i, i] / matrix[i].sum())
            if matrix[i].sum() else None for i, c in enumerate(classes)}}


def _fit_predict(kind, train, test, seed, origin, utc_offset_minutes, classes=CLASSES):
    """T1 architectures, optimizer, augmentation and T2 fixed final-epoch schedule.

    Time-only logistic sees exactly two features, train-standardized. It has no
    CSI or segment ids. No test data chooses epochs, scaling, or class weights.
    """
    import torch
    from .models import Classifier, augment

    torch.set_num_threads(TRAINING["threads"])
    torch.manual_seed(seed)
    labels = torch.tensor([classes.index(w.label) for w in train], dtype=torch.long)
    counts = torch.bincount(labels, minlength=2)
    _require(bool((counts > 0).all()), "both training classes are required")
    if kind == "time_only":
        train_x = torch.from_numpy(time_features(train, origin, utc_offset_minutes))
        test_x = torch.from_numpy(time_features(test, origin, utc_offset_minutes))
        mean, std = train_x.mean(0), train_x.std(0, unbiased=False).clamp_min(1e-6)
        train_x, test_x = (train_x - mean) / std, (test_x - mean) / std
        model = torch.nn.Linear(2, 2)
    else:
        train_x = torch.from_numpy(np.stack([w.x for w in train]))
        test_x = torch.from_numpy(np.stack([w.x for w in test]))
        model = Classifier(kind, 11, 2, hz=5)
    optimizer = torch.optim.AdamW(model.parameters(), lr=TRAINING["lr"], weight_decay=0.01)
    loss_fn = torch.nn.CrossEntropyLoss(weight=counts.sum() / (2 * counts.float()))
    epochs = TRAINING["cnn_epochs" if kind == "cnn" else "logistic_epochs"]
    for epoch in range(epochs):
        model.train()
        multiplier = min(1.0, (epoch + 1) / 2) * 0.5 * (1 + math.cos(math.pi * max(0, epoch - 1) / max(1, epochs - 1)))
        for group in optimizer.param_groups:
            group["lr"] = TRAINING["lr"] * multiplier
        indices = torch.randperm(len(train))[:TRAINING["epoch_windows"]]
        for ii in indices.split(TRAINING["batch_size"]):
            x = train_x[ii]
            if kind != "time_only":
                x = augment(x, True, 8)
            optimizer.zero_grad(set_to_none=True)
            loss_fn(model(x), labels[ii]).backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
    model.eval()
    with torch.inference_mode():
        return torch.cat([model(x).softmax(1)[:, 1] for x in test_x.split(256)]).numpy()


def time_features(windows, origin, utc_offset_minutes):
    times = np.asarray([(w.start_ms + w.end_ms) / 2 for w in windows], dtype=np.float64)
    return np.column_stack((((times / 60000 + utc_offset_minutes) % 1440) / 60,
                            (times - origin) / 60000)).astype(np.float32)


def permute_segments(windows, seed):
    """Permute labels ONCE per whole segment, preserving all window membership.

    Unequal segment lengths need not preserve window-level balance. Never shuffle
    overlapping windows independently or select a permutation based on its AUC.
    """
    labels = {w.segment: w.label for w in windows}
    ids = sorted(labels)
    shuffled = np.random.default_rng(seed).permutation([labels[s] for s in ids])
    mapping = dict(zip(ids, shuffled.tolist(), strict=True))
    return [replace(w, label=mapping[w.segment]) for w in windows], mapping


def evaluate(windows, origin, utc_offset_minutes=420, predictor=None, shuffle_seeds=SHUFFLE_SEEDS, classes=CLASSES):
    _require(tuple(classes) in PAIRS.values(), "unsupported desk comparison")
    windows = [w for w in windows if w.label in classes]
    predictor = predictor or _fit_predict
    folds = block_folds(windows)
    configs = [("time_only", 17), ("logistic", 17), *[("cnn", seed) for seed in TRAINING["seeds"]]]

    def run(rows, selected_configs):
        pooled = {f"{kind}:{seed}": ([], []) for kind, seed in selected_configs}
        results = []
        for fold in folds:
            train, test = [rows[i] for i in fold["train"]], [rows[i] for i in fold["test"]]
            result = {k: v for k, v in fold.items() if k not in ("train", "test")}
            result.update(train_windows=len(train), test_windows=len(test),
                          train_classes=dict(Counter(w.label for w in train)),
                          test_classes=dict(Counter(w.label for w in test)), models=[])
            if {w.label for w in train} != set(classes) or not test:
                result["skipped"] = "insufficient training/test class support after embargo"
                results.append(result)
                continue
            for kind, seed in selected_configs:
                score = np.asarray(predictor(kind, train, test, seed, origin, utc_offset_minutes, classes=classes), float)
                _require(score.shape == (len(test),), "invalid predictor output shape")
                actual = [classes.index(w.label) for w in test]
                measured = classification_metrics(actual, score, classes)
                result["models"].append({"model": kind, "seed": seed, **measured})
                pooled[f"{kind}:{seed}"][0].extend(actual)
                pooled[f"{kind}:{seed}"][1].extend(score.tolist())
            results.append(result)
        return {"folds": results, "pooled": {name: classification_metrics(*values, classes=classes) for name, values in pooled.items()}}

    real = run(windows, configs)
    counts = Counter(w.label for w in windows)
    missing = [c for c in classes if not counts[c]]
    real.update(classes=classes, windows_per_class={c: counts[c] for c in classes}, missing_window_classes=missing,
                status="missing window class: " + ", ".join(missing) if missing else
                "scored" if any("skipped" not in f for f in real["folds"]) else "no scorable block after embargo")
    real["fold_definition"] = "UTC-epoch-aligned 30-minute half-open wall-clock blocks; +/-10-minute embargo excludes any window overlap"
    real["pooled_definition"] = "out-of-block predictions concatenated; one-class folds have null AUC; pooled AUC can reflect between-block shifts"
    controls = []
    # Both CSI architectures are tested; CNN seed17 bounds the repeated control cost.
    if len({w.segment for w in windows}) >= 4 and {w.label for w in windows} == set(classes):
        for seed in shuffle_seeds:
            shuffled, mapping = permute_segments(windows, seed)
            control = run(shuffled, [("logistic", 17), ("cnn", 17)])
            controls.append({"permutation_seed": seed, "segment_labels": mapping,
                             "unchanged_segments": sum(mapping[w.segment] == w.label for w in
                                 {w.segment: w for w in windows}.values()), **control})
    real["shuffle"] = {"runs": controls, "target_auc": 0.5, "tolerance": 0.1,
                       "definition": "whole-segment label permutation on identical windows/folds/embargo; logistic and CNN seed17; fixed seeds, no cherry-picking",
                       "status": "measured" if controls else "insufficient segments/classes; requires >=4 scored segments and both classes"}
    real["checks"] = confound_verdict(real)
    return real


def confound_verdict(evaluation):
    baseline = evaluation["pooled"]["time_only:17"]["auc"]
    shuffle = {}
    for name in ("logistic:17", "cnn:17"):
        values = [r["pooled"][name]["auc"] for r in evaluation["shuffle"]["runs"]]
        values = [v for v in values if v is not None]
        mean = float(np.mean(values)) if values else None
        shuffle[name] = {"scorable_permutations": len(values), "mean_auc": mean,
                         "auc_range": [min(values), max(values)] if values else None,
                         "near_chance": abs(mean - 0.5) <= 0.1 if len(values) >= 5 else None}
    beats = {name: measured["auc"] > baseline if baseline is not None and measured["auc"] is not None else None
             for name, measured in evaluation["pooled"].items() if not name.startswith("time_only")}
    ready = all(v is True for v in beats.values()) and all(v["near_chance"] is True for v in shuffle.values())
    return {"csi_beats_time_only_pooled_auc": beats, "shuffle": shuffle,
            "diagnostics_pass": ready,
            "interpretation": "Necessary diagnostics only; no stationary-person, vacancy, or production claim even if true."}


def evaluate_comparisons(capture, utc_offset_minutes=420, predictor=None, shuffle_seeds=SHUFFLE_SEEDS):
    results = {}
    for name, classes in PAIRS.items():
        measured = evaluate(capture.windows, capture.reports[0]["at"], utc_offset_minutes,
                            predictor=predictor, shuffle_seeds=shuffle_seeds, classes=classes)
        counts = Counter(r["label"] for r in capture.reports)
        measured.update(raw_reports_per_class={c: counts[c] for c in classes},
                        missing_report_classes=[c for c in classes if not counts[c]],
                        interpretation="Weak desk presence vs locked session" if name == "primary" else
                        "Exploratory desk presence vs unlocked long idle, which mixes absence and still reading; not absence truth")
        results[name] = measured
    return results


def replay_engine(capture):
    """Send sanitized mapped reports to the existing TS engine, never to serial.

    Temporary files prevent pipe deadlocks for hours of reports. They are removed
    automatically and are never placed inside the read-only capture directory.
    """
    with tempfile.TemporaryDirectory(prefix="wifi-desk-") as temporary:
        source, output = Path(temporary) / "mapped.jsonl", Path(temporary) / "states.jsonl"
        with source.open("w", encoding="utf-8") as stream:
            for r in capture.reports:
                stream.write(json.dumps({k: r[k] for k in ("boot", "at", "packet")}, allow_nan=False) + "\n")
        with output.open("w", encoding="utf-8") as stream:
            completed = subprocess.run(["node", "--experimental-strip-types", str(ROOT / "scripts/replay-wifi-engine-auto.ts"),
                                        str(source)], stdout=stream, stderr=subprocess.PIPE, text=True, check=False)
        _require(completed.returncode == 0, "automatic engine replay failed; run the TS adapter separately to inspect input")
        with output.open(encoding="utf-8") as stream:
            states = [json.loads(line) for line in stream]
    _require(len(states) == len(capture.reports), "engine replay report count mismatch")
    for r, state in zip(capture.reports, states, strict=True):
        _require(all(state[k] == (r["packet"][k] if k in ("seq", "timeMs") else r[k])
                     for k in ("boot", "at", "seq", "timeMs")), "engine replay clock mismatch")
    return states


def heuristic_metrics(capture, states):
    _require(len(states) == len(capture.reports), "heuristic state count mismatch")
    usable_states = {"NO PRESENCE", "PRESENCE", "MOTION", "HIGH MOTION"}
    pairs = list(zip(capture.reports, states, strict=True))

    def shares(selected):
        usable = [s for _, s in selected if s["calibrated"] and s["state"] in usable_states]
        return {"reports": len(usable), "excluded_unready_reports": len(selected) - len(usable),
                "PRESENCE": sum(s["state"] == "PRESENCE" for s in usable) / len(usable) if usable else None,
                "MOTION": sum(s["state"] in ("MOTION", "HIGH MOTION") for s in usable) / len(usable) if usable else None,
                "any_presence": sum(s["presence"] for s in usable) / len(usable) if usable else None}

    def measure(selected, classes):
        eligible = [(r, s) for r, s in selected if r["eligible"] and r["label"] in classes]
        usable = [(r, s) for r, s in eligible if s["calibrated"] and s["state"] in usable_states]
        measured = classification_metrics([classes.index(r["label"]) for r, _ in usable],
                                          [float(s["presence"]) for _, s in usable], classes)
        return {**measured, "excluded_unready_reports": len(eligible) - len(usable)}

    by_block = defaultdict(list)
    for pair in pairs:
        by_block[int(pair[0]["at"] // BLOCK_MS)].append(pair)
    lookup = {(r["boot"], r["at"]): s for r, s in pairs}
    times = np.asarray([r["at"] for r in capture.reports])
    scores, indices = {}, []
    for i, w in enumerate(capture.windows):
        lo = int(np.searchsorted(times, w.start_ms))
        rows = capture.reports[lo:lo + 50]
        selected = [lookup[r["boot"], r["at"]] for r in rows]
        if len(selected) == 50 and all(s["calibrated"] and s["state"] in usable_states for s in selected):
            scores[i] = float(np.mean([s["presence"] for s in selected]))
            indices.append(i)
    comparisons = {}
    for name, classes in PAIRS.items():
        selected_indices = [i for i in indices if capture.windows[i].label in classes]
        measured = measure(pairs, classes)
        missing = [c for c in classes if not any(r["eligible"] and r["label"] == c for r, _ in pairs)]
        comparisons[name] = {"classes": classes, "missing_eligible_report_classes": missing,
                             "overall": measured, "blocks": {str(k): measure(v, classes) for k, v in sorted(by_block.items())},
                             "matched_windows": classification_metrics(
                                 [classes.index(capture.windows[i].label) for i in selected_indices],
                                 [scores[i] for i in selected_indices], classes)}
    return {"unit": "full-rate calibrated report points after physical guards",
            "score": "boolean engine presence; threshold 0.5, presence => desk_present; absence => comparison class (weak proxy only, idle_long is not absence truth)",
            "comparisons": comparisons,
            "state_shares_per_class": {c: {"raw": shares([(r, s) for r, s in pairs if r["label"] == c]),
                                                  "after_guards": shares([(r, s) for r, s in pairs if r["label"] == c and r["eligible"]])}
                                       for c in LABELS},
            "window_score": "mean of 50 causal per-report presence flags; usable states required for every report; threshold >=0.5",
            "max_refinements": max((s["refinements"] for s in states), default=0)}


def descriptive_features(capture):
    """Raw and guard-eligible point summaries; never model inputs or references.

    Shape is mean raw power divided by its eight-bin mean. Distances are RMS
    between each report's unit-mean shape and the first eligible desk_present
    segment/boot's mean shape. No present reference means null distances.
    """
    reference_row = next((r for r in capture.reports if r["eligible"] and r["label"] == "desk_present"), None)
    reference = None

    def shape(values):
        return values / max(float(values.mean()), 1e-6)

    if reference_row is not None:
        reference_rows = [r for r in capture.reports if r["eligible"] and
                          (r["segment"], r["boot"]) == (reference_row["segment"], reference_row["boot"])]
        reference = shape(np.asarray([r["packet"]["amplitude"] for r in reference_rows], float).mean(0))

    def distribution(values):
        if not values:
            return {"samples": 0, "mean": None, "std": None, "p10": None, "median": None, "p90": None}
        return {"samples": len(values), "mean": float(np.mean(values)), "std": float(np.std(values)),
                "p10": float(np.percentile(values, 10)), "median": float(np.median(values)), "p90": float(np.percentile(values, 90))}

    def summarize(rows):
        distances = [float(np.sqrt(np.mean((shape(np.asarray(r["packet"]["amplitude"], float)) - reference)**2)))
                     for r in rows] if reference is not None else []
        return {"reports": len(rows), "jitter": distribution([r["packet"]["jitter"] for r in rows if "jitter" in r["packet"]]),
                "jitterSlow": distribution([r["packet"]["jitterSlow"] for r in rows if "jitterSlow" in r["packet"]]),
                "amplitude_shape_distance": distribution(distances)}

    return {"definition": "Report points, not independent visits. Raw includes physical guards; after_guards excludes them and all ambiguous/unlabelled points. Missing features remain null. Descriptive only, never fitted into any model.",
            "shape_distance_definition": "Per-report raw power / mean power; RMS to the unit-mean average raw-power shape of the first guard-eligible desk_present segment and boot.",
            "reference": {"segment": reference_row["segment"], "boot": reference_row["boot"]} if reference_row is not None else None,
            "per_class": {c: {"raw": summarize([r for r in capture.reports if r["label"] == c]),
                              "after_guards": summarize([r for r in capture.reports if r["label"] == c and r["eligible"]])}
                          for c in LABELS}}


def inventory(capture, utc_offset_minutes=420):
    raw_counts, eligible_counts, excluded = Counter(), Counter(), Counter()
    hours = {label: {str(hour): {"reports": 0, "eligible_reports": 0, "windows": 0} for hour in range(24)} for label in LABELS}
    zone = timezone(timedelta(minutes=utc_offset_minutes))
    for r in capture.reports:
        label = r["label"]
        raw_counts[label] += 1
        hour = str(datetime.fromtimestamp(r["at"] / 1000, zone).hour)
        hours[label][hour]["reports"] += 1
        if r["eligible"]:
            eligible_counts[label] += 1
            hours[label][hour]["eligible_reports"] += 1
        else:
            excluded[label if label not in SCORED_LABELS else "physical_guard"] += 1
    for w in capture.windows:
        hour = str(datetime.fromtimestamp((w.start_ms + w.end_ms) / 2000, zone).hour)
        hours[w.label][hour]["windows"] += 1
    summaries = []
    start, end = capture.reports[0]["at"], capture.reports[-1]["at"] + 200
    for s in capture.segments:
        if s.start_ms < end and s.end_ms > start:
            summaries.append({"index": s.index, "label": s.label, "start_ms": s.start_ms, "end_ms": s.end_ms,
                              "eligible_start_ms": s.eligible_ms if s.label in SCORED_LABELS else None})
    # Ignore ambiguous transitions when counting A/B alternations, but stale
    # desk gaps break a chain: no inferred alternation over unobserved labels.
    abab = {}
    for name, classes in PAIRS.items():
        last, alternations, sequences = None, 0, []
        for s in summaries:
            if s["label"] not in (*classes, "ambiguous"):
                last = None
            elif s["label"] in classes and s["label"] != last:
                alternations += int(last is not None)
                sequences.append(s["label"])
                last = s["label"]
        abab[name] = {"classes": classes, "alternations": alternations, "sequence": sequences}
    return {"reports": len(capture.reports), "desk_samples": len(capture.desk), "windows": len(capture.windows),
            "start_ms": start, "end_ms": end, "boot_offsets_ms": capture.offsets,
            "diagnostics": capture.diagnostics, "raw_label_reports": {c: raw_counts[c] for c in LABELS},
            "eligible_reports": {c: eligible_counts[c] for c in SCORED_LABELS}, "excluded_reports": dict(excluded),
            "windows_per_class": {c: sum(w.label == c for w in capture.windows) for c in SCORED_LABELS}, "segments": summaries,
            "hour_of_day_per_class": hours, "utc_offset_minutes": utc_offset_minutes,
            "present_idle_s": capture.present_idle_s, "feature_summaries": descriptive_features(capture), "abab": abab,
            "abab_definition": "Per-comparison label alternations, collapsing ambiguous intervals; unlabelled gaps and the third scored class break chains"}


def write_outputs(report, out):
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "report.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    inv = report["inventory"]
    lines = ["# WIFI-V3-T3 desk-session development report", "", *[f"- {s}" for s in LIMITATIONS], "",
             "## Protocol", "",
             f"Labels: nearest earlier desk sample, age <=3 s. Unlocked idle <{inv['present_idle_s']:g} s is desk_present; locked is locked_away; unlocked idle >=600 s is idle_long; otherwise ambiguous.",
             "Exclude ambiguous/unlabelled. Arrival guard: first 30 s of desk_present after locked_away, idle_long, or unlabelled (also capture start). Each locked_away run excludes first 120 s. idle_long has no guard.",
             "Ambiguous idle is not a departure: present -> ambiguous -> present never restarts the arrival guard. An existing arrival deadline carries across a brief ambiguous interval. Missing desk samples restart arrival guards.",
             "A: 8 log1p power bins, jitter, slow jitter and availability mask; normalize_window; 10 s / 2.5 s stride, 50 reports, gaps <=400 ms.",
             "Windows stay in one label segment, clock epoch and wall-clock block. Leave-one-BLOCK-out; any training window overlapping the +/-10 min embargo is removed.",
             "Automatic engine calibration starts at first report; refinements stay on and baseline survives reboot/gap continuity breaks, as in monitor.ts.",
             "CNN seeds 17/29/43, logistic seed17; T1 models/optimizer, T2 fixed final epochs, no held-out tuning. Threshold 0.5.",
             "Time-only logistic sees hour-of-day and minutes since capture start only; its scaling is fit on training windows.", "",
             "## Capture and confounds", "",
             f"Reports: {inv['reports']}; desk samples: {inv['desk_samples']}; windows: {inv['windows']}.",
             f"Raw label counts: {inv['raw_label_reports']}. Eligible: {inv['eligible_reports']}. Exclusions: {inv['excluded_reports']}.",
             f"Recorder/clock diagnostics: {inv['diagnostics']}. Clock epochs: {len(inv['boot_offsets_ms'])}.",
             f"ABAB per comparison: {inv['abab']}. Fewer than 3 alternations cannot contain A-B-A-B; a third class or unlabelled gap breaks the chain.",
             f"Hour of day uses fixed UTC offset {inv['utc_offset_minutes']} minutes; counts below are eligible report points, not independent visits.", "",
             "| Hour | desk_present | locked_away | idle_long |", "| --- | ---: | ---: | ---: |"]
    for hour in range(24):
        counts = [inv["hour_of_day_per_class"][c][str(hour)]["eligible_reports"] for c in SCORED_LABELS]
        if any(counts):
            lines.append(f"| {hour:02d} | " + " | ".join(str(n) for n in counts) + " |")
    features = inv["feature_summaries"]
    lines.extend(["", "## Descriptive features", "", features["definition"], features["shape_distance_definition"],
                  f"Shape reference (null if unavailable): {features['reference']}.", "",
                  "| Class | Scope | Reports | Mean jitter | Mean jitterSlow | Mean shape distance |",
                  "| --- | --- | ---: | --- | --- | --- |"])
    for label, scopes in features["per_class"].items():
        for scope, values in scopes.items():
            lines.append(f"| {label} | {scope} | {values['reports']} | {values['jitter']['mean']} | {values['jitterSlow']['mean']} | {values['amplitude_shape_distance']['mean']} |")
    lines.append("Distribution counts/std/quantiles and raw hour counts for every class are in report.json. These summaries are never model inputs.")
    h = report["heuristic"]
    for name, evaluation in report["evaluation"].items():
        negative, positive = evaluation["classes"]
        heuristic = h["comparisons"][name]
        lines.extend(["", f"## {name.capitalize()}: {positive} vs {negative}", "", evaluation["interpretation"],
                      f"Status: {evaluation['status']}. Missing raw report classes: {evaluation['missing_report_classes']}. Missing window classes: {evaluation['missing_window_classes']}.",
                      evaluation["pooled_definition"],
                      f"Confusion rows=actual, columns=predicted, order=[{negative}, {positive}]. Undefined metrics are null.", "",
                      f"| Model:seed or unit | n | AUC | Recall {negative} | Recall {positive} | Confusion |",
                      "| --- | ---: | --- | --- | --- | --- |"])
        for model, m in [*evaluation["pooled"].items(), ("Heuristic report points", heuristic["overall"]), ("Heuristic matched windows", heuristic["matched_windows"])]:
            lines.append(f"| {model} | {m['samples']} | {m['auc']} | {m['recall'][negative]} | {m['recall'][positive]} | {m['confusion']} |")
        lines.extend(["", f"CSI must beat time-only pooled AUC: {evaluation['checks']['csi_beats_time_only_pooled_auc']}.",
                      evaluation["shuffle"]["definition"],
                      f"Shuffle status: {evaluation['shuffle']['status']}. Results: {evaluation['checks']['shuffle']}.",
                      f"Necessary diagnostics pass: {evaluation['checks']['diagnostics_pass']}.",
                      f"Scored blocks: {sum('skipped' not in f for f in evaluation['folds'])}/{len(evaluation['folds'])}; "
                      f"blocks sharing train/test segments: {sum(bool(f['shared_segments']) for f in evaluation['folds'])}.",
                      f"Heuristic missing eligible classes: {heuristic['missing_eligible_report_classes']}; excluded unready eligible reports: {heuristic['overall']['excluded_unready_reports']}."])
    lines.extend(["", "## Full-rate heuristic per class", "", h["score"],
                  "Shares use calibrated usable reports; raw includes guards. after_guards excludes ambiguous/unlabelled.", "",
                  "| Weak class | Scope | Reports | PRESENCE | MOTION/HIGH MOTION | Any presence |",
                  "| --- | --- | ---: | --- | --- | --- |"])
    for label, scopes in h["state_shares_per_class"].items():
        for scope, share in scopes.items():
            lines.append(f"| {label} | {scope} | {share['reports']} | {share['PRESENCE']} | {share['MOTION']} | {share['any_presence']} |")
    lines.extend(["", f"Automatic refinements: {h['max_refinements']}. One full chronological replay is reused by both comparisons.",
                  "Report-point and overlapping-window denominators differ; per-block/model counts and metrics are in report.json.",
                  "Shuffle target mean AUC 0.5 +/-0.1 over >=5 scorable permutations; elevated scores flag temporal/segment confounding or leakage.",
                  "Skipped folds, one-class folds, absent classes and unready engine states remain explicit; no fabricated chance result.",
                  "Weak desk-activity labels, one site, one board; not stationary-person validation; no vacancy claim."])
    _require(len(lines) <= 200, "REPORT.md exceeds 200 lines")
    (out / "REPORT.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--present-idle-s", type=float, default=120.0, help="unlocked desk_present idle threshold in seconds, default 120; at most 600")
    parser.add_argument("--utc-offset-minutes", type=int, default=420, help="hour-of-day offset, default Asia/Bangkok +420")
    args = parser.parse_args(argv)
    source, target = args.capture.resolve(), args.out.resolve()
    if target == source or source in target.parents:
        parser.error("--out must be outside the read-only capture directory")
    if not -720 <= args.utc_offset_minutes <= 840:
        parser.error("UTC offset must be in [-720, 840] minutes")
    try:
        capture = load_capture(source, args.present_idle_s)
        print(f"Loaded {len(capture.reports)} unique reports and {len(capture.windows)} windows. Replaying engine...", flush=True)
        heuristic = heuristic_metrics(capture, replay_engine(capture))
        print("Running fixed block evaluation and segment-permutation controls...", flush=True)
        evaluation = evaluate_comparisons(capture, args.utc_offset_minutes)
        report = {"task": "WIFI-V3-T3", "limitations": LIMITATIONS, "training": TRAINING,
                  "inventory": inventory(capture, args.utc_offset_minutes), "evaluation": evaluation, "heuristic": heuristic}
        write_outputs(report, target)
        print(f"Raw labels: {report['inventory']['raw_label_reports']}. Eligible: {report['inventory']['eligible_reports']}.", flush=True)
        for name, measured in evaluation.items():
            print(f"{name}: {measured['status']}; missing raw classes: {measured['missing_report_classes']}", flush=True)
    except (ValueError, OSError) as exc:
        # Controlled messages above never include raw protocol/desk contents.
        parser.error(str(exc) if isinstance(exc, ValueError) else "input/output or Node executable unavailable")
    print("Wrote report.json and REPORT.md. Weak desk-activity labels; no vacancy claim.", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

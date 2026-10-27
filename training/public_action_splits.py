"""Group-level train/val/test assignment shared by the public action ingests.

A group (a MEVA date/time window, a CAUCAFall subject) always lands in exactly
one split. Groups are placed largest first into the split whose per-label
shortfall against the target ratio is biggest, so every label is represented
in every split whenever the groups allow it.
"""
from __future__ import annotations

import hashlib
from collections import Counter

SPLITS = ("train", "val", "test")
RATIOS = (0.7, 0.15, 0.15)


def assign_group_splits(groups: dict[str, Counter], seed: str, ratios=RATIOS) -> dict[str, str]:
    totals: Counter = Counter()
    for counts in groups.values():
        totals.update(counts)
    current = {name: Counter() for name in SPLITS}

    def order(item):
        key, counts = item
        return (-sum(counts.values()), hashlib.sha256(f"{seed}:{key}".encode()).hexdigest())

    assignment = {}
    for key, counts in sorted(groups.items(), key=order):
        def shortfall(name):
            ratio = ratios[SPLITS.index(name)]
            return sum(n * (ratio * totals[label] - current[name][label]) / totals[label]
                       for label, n in counts.items())
        name = max(SPLITS, key=shortfall)
        assignment[key] = name
        current[name].update(counts)
    return _improve(assignment, groups, totals, ratios)


def _cost(assignment: dict[str, str], groups: dict[str, Counter], totals: Counter, ratios) -> float:
    current = {name: Counter() for name in SPLITS}
    for key, name in assignment.items():
        current[name].update(groups[key])
    return sum(((current[name][label] - ratio * total) / total) ** 2
               for name, ratio in zip(SPLITS, ratios, strict=True) for label, total in totals.items())


def _improve(assignment, groups, totals, ratios):
    """Move or swap whole groups while that brings every label closer to the ratios."""
    best = _cost(assignment, groups, totals, ratios)
    keys = sorted(assignment)
    improved = True
    while improved:
        improved = False
        candidates = [{k: name} for k in keys for name in SPLITS if name != assignment[k]]
        candidates += [{a: assignment[b], b: assignment[a]}
                       for i, a in enumerate(keys) for b in keys[i + 1:] if assignment[a] != assignment[b]]
        for change in candidates:
            trial = assignment | change
            cost = _cost(trial, groups, totals, ratios)
            if cost < best - 1e-12:
                assignment, best, improved = trial, cost, True
                break
    return assignment


def split_summary(records: list[dict]) -> dict:
    summary: dict[str, dict[str, int]] = {name: {} for name in SPLITS}
    groups: dict[str, set] = {name: set() for name in SPLITS}
    for record in records:
        labels = summary[record["split"]]
        labels[record["visionai_label"]] = labels.get(record["visionai_label"], 0) + 1
        groups[record["split"]].add(record["split_group"])
    pairs = [(a, b) for i, a in enumerate(SPLITS) for b in SPLITS[i + 1:]]
    leaked = sorted({g for a, b in pairs for g in groups[a] & groups[b]})
    return {"per_split_label": summary, "groups": {k: sorted(v) for k, v in groups.items()},
            "leakage_check": "PASSED" if not leaked else "FAILED", "leaked_groups": leaked}

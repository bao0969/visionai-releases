"""Compact saved HAR measurements only; standard library, no training or CSI access.

python -m training.wifi_har.compact --primary summary-full.json
    --experiments experiments-full.json --out reports/wifi-har-benchmark-20261019
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import gc
import hashlib
import json
import math
import os
from pathlib import Path
import re
import statistics

PRIMARY_BYTES = 300_000
EXPERIMENT_BYTES = 500_000
MARKDOWN_LINES = 400
LABELS = ("empty", "static_presence", "motion")
COMPARISON_FIELDS = ("macro_f1", "empty_false_presence_rate", "static_recall")
CONFOUND = (
    "CONFOUNDED: BUET empties were in one 15-minute block, sit/stand 16-93 minutes later, "
    "and nine of twelve walks approximately 4.7 days earlier (phase 2); ESPectre empties mostly "
    "differ in date from same-date static/motion pairs. Capture chronology is reviewer-provided "
    "pc_monotonic_ns evidence; this code does not independently remeasure the raw CSV chronology. "
    "Neither corpus establishes stationary-person detection. Negative controls test learnable drift; "
    "failure of a small control model cannot remove the known design confound."
)
SCHEMA = {
    "format": "wifi-har-compact-v1",
    "statistics": "[mean, sample SD across seeds]; SD=null for one seed; no decimal rounding in JSON",
    "vector_statistics": "precision/recall/delta = [mean vector, sample-SD vector]",
    "confusion": "rows=true, columns=prediction; sum of fold-pooled matrices over seeds; repeated test windows across seeds are NOT independent samples",
    "classes": "3=empty/static/motion; 4=empty/sit/stand/walk (NOT VALIDATED); binary control names are in coverage",
    "split_counts": "recordings use original publisher labels; class_support uses the experiment's task labels (including early/late for controls)",
    "heuristic_matched": "same_as=all is an exact within-row alias, not missing data",
    "sessions": "strictly >50% empty windows predicted non-empty; arrays follow population seeds; recordings=count each receiver recording; physical=merge BUET _RX1/_RX2, leave ESPectre recording ids separate; ties are not failures",
    "latency": "median_ms=median of recorded fit medians; p95_upper_ms=max recorded fit p95, NOT a pooled percentile; R2 cached source_fit timings deduplicated",
    "rss": "maximum recorded peak process RSS across fits; parameter range is [minimum,maximum]",
    "comparison_fields": list(COMPARISON_FIELDS),
    "comparisons": "candidate/baseline are mean vectors on identical common windows; delta=[mean,SD] from seed-paired candidate-minus-baseline; wins=[winning seeds,eligible seeds] for lower empty FP AND higher static recall",
    "false_presence_per_hour": "false WINDOW decisions / stride-based empty hours, not alert episodes; primary/reference stride2.5 s, post-aligned uplink stride10 s",
}


def mean_sd(values):
    values = [v for v in values if v is not None]
    if not values:
        return [None, None]
    if any(not math.isfinite(v) for v in values):
        raise ValueError("non-finite measurement")
    return [statistics.mean(values), statistics.stdev(values) if len(values) > 1 else None]


def vector_sd(vectors):
    if not vectors:
        return [[], []]
    if len({len(v) for v in vectors}) != 1:
        raise ValueError("inconsistent metric vector dimensions")
    pairs = [mean_sd(column) for column in zip(*vectors, strict=True)]
    return [[v[0] for v in pairs], [v[1] for v in pairs]]


def matrix(value, classes):
    if len(value) != classes or any(len(row) != classes for row in value):
        raise ValueError("confusion matrix dimensions differ from classes")
    if any(isinstance(v, bool) or not isinstance(v, int) or v < 0 for row in value for v in row):
        raise ValueError("confusion matrix must contain nonnegative integer counts")
    return value


def summed(matrices, classes):
    result = [[0] * classes for _ in range(classes)]
    for value in matrices:
        matrix(value, classes)
        for i in range(classes):
            for j in range(classes):
                result[i][j] += value[i][j]
    return result


def recompute(overall, classes, stride=2.5, control=False):
    """Confusion counts are authoritative; ignore redundant saved ratios."""
    c = matrix(overall["confusion"], classes)
    support = [sum(row) for row in c]
    columns = [sum(c[i][j] for i in range(classes)) for j in range(classes)]
    precision = [c[i][i] / columns[i] if columns[i] else 0.0 for i in range(classes)]
    recall = [c[i][i] / support[i] if support[i] else 0.0 for i in range(classes)]
    f1 = [2 * p * r / (p + r) if p + r else 0.0 for p, r in zip(precision, recall, strict=True)]
    n, false = sum(support), support[0] - c[0][0]
    return {"macro_f1": statistics.mean(f1), "accuracy": sum(c[i][i] for i in range(classes)) / n if n else None,
            "precision": precision, "recall": recall, "windows": n,
            "empty_false_presence_rate": false / support[0] if support[0] and not control else None,
            "static_recall": recall[1] if classes == 3 and not control else None,
            "false_presence_per_hour": false * 3600 / (support[0] * stride) if support[0] and not control else None,
            # AUC cannot be reconstructed from confusion counts. Copy the
            # saved pooled probability-based AUC; never approximate it by accuracy.
            "auc": overall.get("auc") if control else None}


def session_counts(bundle):
    recordings, physical = [], defaultdict(lambda: [0, 0])
    for name, metrics in bundle.get("sessions", {}).items():
        c = metrics["confusion"]
        n = sum(c[0])
        if not n:
            continue
        if any(sum(row) for row in c[1:]):
            raise ValueError("a saved empty session also contains non-empty truth labels")
        false = n - c[0][0]
        recordings.append((n, false))
        key = re.sub(r"_RX[12](?=\.npz$)", "", name) if name.startswith("buet/") else name
        physical[key][0] += n
        physical[key][1] += false
    if sum(n for n, _ in recordings) != sum(bundle["overall"]["confusion"][0]):
        raise ValueError("saved session breakdown does not cover all scored empty windows")
    return {"recordings": [len(recordings), sum(2 * false > n for n, false in recordings)],
            "physical": [len(physical), sum(2 * false > n for n, false in physical.values())]}


def population(entries, classes, stride=2.5, control=False):
    """entries=(seed, breakdown) with folds already pooled by the saved run."""
    entries = [(seed, bundle) for seed, bundle in entries if bundle is not None]
    if not entries:
        return None
    values = [recompute(b["overall"], classes, stride, control) for _, b in entries]
    result = {"seeds": [s for s, _ in entries],
              "confusion": summed([b["overall"]["confusion"] for _, b in entries], classes),
              "macro_f1": mean_sd([v["macro_f1"] for v in values]),
              "accuracy": mean_sd([v["accuracy"] for v in values]),
              "precision": vector_sd([v["precision"] for v in values]),
              "recall": vector_sd([v["recall"] for v in values])}
    for key in ("empty_false_presence_rate", "static_recall", "false_presence_per_hour"):
        result[key] = mean_sd([v[key] for v in values])
    if control:
        result["auc"] = mean_sd([v["auc"] for v in values])
    else:
        counts = [session_counts(b) for _, b in entries]
        result["empty_sessions"] = {unit: {"scored": [v[unit][0] for v in counts],
                                            "majority_nonempty": [v[unit][1] for v in counts]}
                                    for unit in ("recordings", "physical")}
    return result


def get_population(row, name):
    value = row.get(name)
    return row[value["same_as"]] if isinstance(value, dict) and "same_as" in value else value


def resources(fits):
    timings, seen = [], set()
    parameters, rss = [], []
    for index, fit in enumerate(fits):
        if fit.get("parameters") is not None:
            parameters.append(fit["parameters"])
        if fit.get("peak_process_rss_bytes") is not None:
            rss.append(fit["peak_process_rss_bytes"])
        timing = fit.get("latency")
        if timing and timing.get("median_ms") is not None and timing.get("p95_ms") is not None:
            key = timing.get("source_fit", index)
            if key not in seen:
                timings.append(timing)
                seen.add(key)
    return {"evaluations": len(fits), "parameters": [min(parameters), max(parameters)] if parameters else None,
            "peak_rss_bytes": max(rss) if rss else None,
            "latency_ms": {"median_ms": statistics.median(t["median_ms"] for t in timings),
                           "p95_upper_ms": max(t["p95_ms"] for t in timings), "profiles": len(timings)} if timings else None}


def label_of(name):
    filename = name.replace("\\", "/").split("/")[-1]
    for label in LABELS:
        if filename.startswith(label + "_"):
            return label
    raise ValueError(f"cannot infer catalogue label from saved recording id: {name}")


def label_counts(names):
    counts = Counter(label_of(n) for n in names)
    return {label: counts[label] for label in LABELS}


def split_name(name):
    for prefix in ("buet_loso", "espectre_loeo"):
        if name.startswith(prefix):
            return prefix
    return name


def metadata(source):
    keys = ("task", "run_id", "status", "quick", "config", "git_head", "git_branch", "wall_seconds", "software", "source_hashes", "onnx", "errors")
    result = {key: source[key] for key in keys if key in source}
    result["training_fits"] = sum(r.get("model") != "heuristic" for r in source.get("results", []))
    result["heuristic_evaluations"] = sum(r.get("model") == "heuristic" for r in source.get("results", []))
    return result


def inventory(source):
    original = source.get("inventory", {})
    return {"counts": original.get("counts", []), "excluded_count": len(original.get("excluded", [])),
            "catalogue_hashes": original.get("catalogue_hashes", {})}


def paired_delta(candidate, baseline, classes, stride, control=False, fingerprints=False):
    pairs = []
    for seed in sorted(candidate.keys() & baseline.keys()):
        cb, bb = candidate[seed], baseline[seed]
        if fingerprints and (not cb.get("test_window_ids_sha256") or not bb.get("test_window_ids_sha256")
                             or cb.get("test_window_ids_sha256") != bb.get("test_window_ids_sha256") or cb.get("folds") != bb.get("folds")):
            raise ValueError("paired R2 arms used different test windows/folds")
        cm, bm = cb["bundle"]["overall"], bb["bundle"]["overall"]
        if [sum(r) for r in cm["confusion"]] != [sum(r) for r in bm["confusion"]]:
            raise ValueError("paired arms have different true-class support")
        c, b = recompute(cm, classes, stride, control), recompute(bm, classes, stride, control)
        pairs.append([c[key] - b[key] if c[key] is not None and b[key] is not None else None for key in COMPARISON_FIELDS])
    return {"paired_seeds": len(pairs), "delta": vector_sd(pairs)}


def compare_means(candidate, baseline):
    if not candidate or not baseline:
        return None
    c, b = candidate["confusion"], baseline["confusion"]
    if any(sum(c[i]) * len(baseline["seeds"]) != sum(b[i]) * len(candidate["seeds"]) for i in range(3)):
        raise ValueError("candidate and heuristic have different per-seed true-class support")
    # Static recall zero for an absent class is retained for compatibility,
    # but it can never qualify a simultaneous-improvement claim.
    if not sum(c[0]) or not sum(b[0]) or not sum(c[1]) or not sum(b[1]):
        return None
    return (candidate["empty_false_presence_rate"][0] < baseline["empty_false_presence_rate"][0]
            and candidate["static_recall"][0] > baseline["static_recall"][0])


def compact_primary(source):
    result = {"schema": SCHEMA, "metadata": metadata(source), "inventory": inventory(source),
              "confound": CONFOUND, "splits": [], "duplicate_audits": [], "aggregates": [], "paired_B_A": []}
    for fold in source.get("splits", []):
        counts = {part: label_counts(fold.get(part, [])) for part in ("train", "val", "test", "calibration_reserved")}
        counts["calibration"] = label_counts(set(fold.get("calibration", {}).values()))
        result["splits"].append({"fold": fold["name"], "counts": counts})
    for row in source.get("duplicate_audits", []):
        result["duplicate_audits"].append({"fold": row["fold"], "representation": row["representation"],
                                            "identical_across_splits": len(row.get("identical_across_splits", []))})
    fits = defaultdict(list)
    for fit in source.get("results", []):
        fits[(split_name(fit["fold"]), fit["representation"], fit["model"], fit["classes"])].append(fit)
    lookup, seeds = {}, {}
    for row in source.get("aggregates", []):
        key = (row["split"], row["representation"], row["model"], row["classes"])
        out = {key: row[key] for key in ("split", "representation", "model", "classes")}
        out["status"] = "NOT VALIDATED; CONFOUNDED" if row["classes"] == 4 else "CONFOUNDED; PUBLIC DATA ONLY"
        for pop in ("all", "heuristic_matched"):
            out[pop] = population([(s["seed"], s.get(pop)) for s in row["seeds"]], row["classes"])
        if out["heuristic_matched"] is not None and out["all"] == out["heuristic_matched"]:
            out["heuristic_matched"] = {"same_as": "all"}
        out["resources"] = resources(fits[key])
        seeds[key] = {s["seed"]: {"bundle": s["all"]} for s in row["seeds"] if s.get("all")}
        lookup[key] = out
        result["aggregates"].append(out)
    for key, row in lookup.items():
        split, rep, model, classes = key
        baseline = lookup.get((split, rep, "heuristic", 3))
        row["beats_heuristic_both"] = compare_means(get_population(row, "heuristic_matched"), baseline["all"]) if classes == 3 and model != "heuristic" and baseline else None
        other = (split, "A", model, classes)
        if rep == "B" and model != "heuristic" and other in seeds:
            result["paired_B_A"].append({"split": split, "model": model, "classes": classes,
                                          **paired_delta(seeds[key], seeds[other], classes, 2.5)})
    return result


def comparison_summary(seeds, name, classes, stride):
    common, candidate, baseline, differences, wins = [], [], [], [], []
    association = []
    for seed in seeds:
        item = seed.get("comparisons", {}).get(name)
        if not item or not item.get("common_windows"):
            continue
        common.append(item["common_windows"])
        if classes == 2:
            association.append(item.get("nonempty_decision_association_with_control_label_auc"))
            continue
        cb, bb = item.get("candidate"), item.get("baseline")
        if not cb or not bb:
            continue
        c, b = recompute(cb["overall"], classes, stride), recompute(bb["overall"], classes, stride)
        if c["windows"] != item["common_windows"] or [sum(r) for r in cb["overall"]["confusion"]] != [sum(r) for r in bb["overall"]["confusion"]]:
            raise ValueError("saved common-window comparison has inconsistent support")
        candidate.append([c[k] for k in COMPARISON_FIELDS])
        baseline.append([b[k] for k in COMPARISON_FIELDS])
        differences.append([c[k] - b[k] if c[k] is not None and b[k] is not None else None for k in COMPARISON_FIELDS])
        if c["empty_false_presence_rate"] is not None and sum(cb["overall"]["confusion"][1]):
            wins.append(c["empty_false_presence_rate"] < b["empty_false_presence_rate"] and c["static_recall"] > b["static_recall"])
    if not common:
        return None
    if classes == 2:
        return {"windows": common, "association_auc": mean_sd(association), "status": "different label semantics; nonempty-decision drift association only"}
    return {"windows": common, "candidate": vector_sd(candidate)[0], "baseline": vector_sd(baseline)[0],
            "delta": vector_sd(differences), "wins": [sum(wins), len(wins)]}


def compact_coverage(coverage):
    controls, references = [], {}
    queues = defaultdict(lambda: {"recordings": 0, "posts": 0, "delivered_per_post_histogram": Counter(), "dropped_reports": 0,
                                 "dropped_lines": 0, "undelivered_tail_reports": 0, "paired_windows": 0, "rejected_posts": 0})
    for entry in coverage:
        if entry["experiment"] == "drift":
            controls.append({"control": entry["control"], "recordings": len(entry.get("recordings", [])),
                             "class_names": entry.get("class_names", []), "folds": entry.get("folds")})
        elif entry["experiment"] == "uplink":
            for rec in entry.get("recordings", []):
                dataset = rec["recording"].split("/")[0]
                for key in ("all", dataset):
                    target = queues[key]
                    target["recordings"] += 1
                    target["posts"] += rec["posts"]
                    target["delivered_per_post_histogram"].update(rec.get("delivered_report_counts", []))
                    for counter in ("dropped_reports", "dropped_lines", "undelivered_tail_reports", "rejected_posts"):
                        target[counter] += rec.get(counter, 0)
                    target["paired_windows"] += rec.get("paired_25_report_posts", 0)
        elif entry["experiment"] == "reference":
            fold = references.setdefault(entry["fold"], {"fold": entry["fold"], "representations": {}})
            if "representations" in entry:
                fold["validation_reserved"] = label_counts(entry.get("validation_reserved", []))
                for rep, parts in entry["representations"].items():
                    fold["representations"][rep] = {}
                    for part, data in parts.items():
                        fold["representations"][rep][part] = {
                            **{k: data[k] for k in ("candidate_windows", "supported_windows", "dropped_windows")},
                            "dropped_recordings": len(data.get("dropped_recordings", [])),
                            "reference_recordings": len(set(data.get("references", {}).values())),
                            "reference_windows": sum(data.get("reference_windows", {}).values())}
            else:
                rep = entry["representation"].removesuffix("-ref")
                if rep not in fold["representations"]:
                    raise ValueError("reference coverage summary precedes its base coverage")
                test = fold["representations"][rep]["test"]
                count = entry["heuristic_matched_test"]
                if "heuristic_matched_windows" in test and test["heuristic_matched_windows"] != count:
                    raise ValueError("plain/reference coverage differs")
                test["heuristic_matched_windows"] = count
    for data in queues.values():
        hist = data["delivered_per_post_histogram"]
        if sum(hist.values()) != data["posts"]:
            raise ValueError("queue post histogram does not match post count")
        data["delivered_reports"] = sum(n * count for n, count in hist.items())
        data["delivered_per_post_histogram"] = dict(sorted(hist.items()))
    return {"drift": controls, "queue": dict(queues), "reference": list(references.values())}


def compact_experiments(source):
    result = {"schema": SCHEMA, "confound": CONFOUND, "runs": {}}
    for run_id, source_run in source.get("runs", {}).items():
        out = {"metadata": metadata(source_run), "inventory": inventory(source_run),
               "coverage": compact_coverage(source_run.get("coverage", [])), "split_counts": [],
               "skipped": [{k: v for k, v in item.items() if k != "counts"} for item in source_run.get("skipped", [])],
               "aggregates": [], "paired_deltas": []}
        for audit in source_run.get("split_audits", []):
            out["split_counts"].append({"experiment": audit["experiment"], "fold": audit["fold"] if "fold" in audit else audit["name"],
                                        "representation": audit["representation"],
                                        "duplicate_count": len(audit.get("identical_windows_across_splits", [])),
                                        "partitions": {p: {"recordings": label_counts(v.get("recordings", [])),
                                                            "windows": v["windows"], "class_support": v["class_support"]}
                                                       for p, v in audit.get("partitions", {}).items()}})
        fits = defaultdict(list)
        for fit in source_run.get("results", []):
            fits[(fit["experiment"], fit["protocol"], fit["representation"], fit["model"], fit["classes"])].append(fit)
        seed_lookup = {}
        for row in source_run.get("pooled", []):
            key = tuple(row[k] for k in ("experiment", "protocol", "representation", "model", "classes"))
            control, stride = row["classes"] == 2, 10.0 if row["experiment"] == "uplink" else 2.5
            target = {k: row[k] for k in ("experiment", "protocol", "representation", "model", "classes")}
            target["all"] = population([(s["seed"], s["metrics"]) for s in row["seeds"]], row["classes"], stride, control)
            matched = []
            for seed in row["seeds"]:
                c = seed.get("comparisons", {}).get("heuristic", {})
                bundle = c.get("control_model_on_common") if control else c.get("candidate")
                matched.append((seed["seed"], bundle))
            target["heuristic_matched"] = population(matched, row["classes"], stride, control)
            if target["heuristic_matched"] is not None and target["heuristic_matched"] == target["all"]:
                target["heuristic_matched"] = {"same_as": "all"}
            target["resources"] = resources(fits[key])
            target["comparisons"] = {name: comparison_summary(row["seeds"], name, row["classes"], stride)
                                     for name in ("primary_A", "heuristic", "lossy_heuristic")}
            target["control_positive"] = None
            if control:
                f1, auc = target["all"]["macro_f1"][0], target["all"]["auc"][0]
                config = source_run.get("config", {})
                if auc is not None:
                    target["control_positive"] = auc >= config.get("control_positive_auc", 0.65) and f1 >= config.get("control_positive_macro_f1", 0.60)
            seed_lookup[key] = {s["seed"]: {**{k: s.get(k) for k in ("folds", "test_window_ids_sha256")}, "bundle": s["metrics"]} for s in row["seeds"]}
            out["aggregates"].append(target)
        for key, seeds in seed_lookup.items():
            experiment, protocol, rep, model, classes = key
            base = {"A25": "A", "A50m": "A", "A-ref": "A", "B-ref": "B"}.get(rep)
            other = (experiment, protocol, base, model, classes)
            if other in seed_lookup:
                out["paired_deltas"].append({"experiment": experiment, "protocol": protocol, "representation": rep,
                                              "baseline": base, "model": model, "classes": classes,
                                              **paired_delta(seeds, seed_lookup[other], classes, 10.0 if experiment == "uplink" else 2.5,
                                                              fingerprints=True)})
        result["runs"][run_id] = out
    return result


def number(value, signed=False):
    if value is None:
        return "N/A"
    return format(value, "+.4f" if signed else ".4f")


def stat(value, confounded=True, signed=False):
    if not value or value[0] is None:
        return "N/A"
    mean, sd = value
    text = number(mean, signed)
    if sd is not None:
        text += " ± " + number(sd)
    return text + (" C" if confounded else "")


def triple(row, matched=False):
    if row is None:
        return "N/A"
    pop = get_population(row, "heuristic_matched" if matched else "all")
    if pop is None:
        return "N/A"
    return " / ".join(stat(pop[key]) for key in COMPARISON_FIELDS)


def session_cell(row, pop_name="all"):
    if row is None:
        return "N/A"
    pop = get_population(row, pop_name)
    if pop is None:
        return "N/A"
    counts = pop["empty_sessions"]["recordings"]
    scored = statistics.mean(counts["scored"])
    failed = statistics.mean(counts["majority_nonempty"])
    return f"{failed:g}/{scored:g} C; FP {stat(pop['empty_false_presence_rate'])}"


def experiment_rows(experiments):
    return [(name, row) for name, run in experiments["runs"].items() if not run["metadata"].get("quick") for row in run["aggregates"]]


def make_answers(primary, experiments):
    answers = {}
    eligible = [r for r in primary["aggregates"] if r["classes"] == 3 and r.get("beats_heuristic_both") is not None]
    wins = [r for r in eligible if r["beats_heuristic_both"]]
    examples = []
    for row in wins[:2]:
        baseline = next(r for r in primary["aggregates"] if r["classes"] == 3 and r["model"] == "heuristic" and r["split"] == row["split"] and r["representation"] == row["representation"])
        c, b = get_population(row, "heuristic_matched"), baseline["all"]
        examples.append(f"{row['split']}/{row['representation']}/{row['model']}: empty FP {number(c['empty_false_presence_rate'][0])} C vs "
                        f"{number(b['empty_false_presence_rate'][0])} C; static recall {number(c['static_recall'][0])} C vs {number(b['static_recall'][0])} C")
    answers["a"] = (f"{'Yes descriptively' if wins else 'No'}: {len(wins)}/{len(eligible)} eligible primary learned model/representation/protocol rows "
                    "beat the heuristic on BOTH lower empty window FP and higher static recall on identical heuristic-supported windows. "
                    + ("Examples: " + "; ".join(examples) + ". " if examples else "All per-row rates and empty-session counts are in the tables. ")
                    + "These are seed-mean comparisons, not significance tests or stationary-person evidence; all presence scores are CONFOUNDED.")
    pairs = [r for r in primary["paired_B_A"] if r["classes"] == 3 and r["paired_seeds"]]
    by_model = defaultdict(list)
    protocols = {r["split"] for r in eligible}
    for pair in pairs:
        by_model[pair["model"]].append(pair)
    consistent = [m for m, rows in by_model.items() if {r["split"] for r in rows} == protocols and all(r["delta"][0][0] >= 0.05 for r in rows)]
    material = sum(r["delta"][0][0] >= 0.05 for r in pairs)
    if pairs:
        differences = [r["delta"][0][0] for r in pairs]
        answers["b"] = (f"B reaches ≥5 pp macro-F1 gain over A in {material}/{len(pairs)} primary model/protocol pairs. "
                        f"{len(consistent)}/{len(by_model)} models do so in EVERY reported primary protocol "
                        f"({', '.join(consistent) or 'none'}); this is the definition of consistent used here. "
                        f"B−A ranges {number(min(differences), True)} to {number(max(differences), True)} C. "
                        "This does not establish a hardware limit or validate a richer uplink at the owner's site.")
    else:
        answers["b"] = "No eligible seed-paired primary A/B measurements; consistency is unavailable."
    paired = [(name, pair) for name, run in experiments["runs"].items() if not run["metadata"].get("quick") for pair in run["paired_deltas"] if pair["paired_seeds"]]
    reference = [(n, p) for n, p in paired if p["experiment"] == "reference"]
    text = []
    for rep in ("A-ref", "B-ref"):
        values = [p["delta"][0][0] for _, p in reference if p["representation"] == rep]
        both = [p for _, p in reference if p["representation"] == rep and all(v is not None for v in p["delta"][0][1:])
                and p["delta"][0][1] < 0 and p["delta"][0][2] > 0]
        if values:
            text.append(f"{rep}: F1 improves in {sum(v > 0 for v in values)}/{len(values)} pairs; lower empty FP AND higher static recall "
                        f"in {len(both)}/{len(values)}; F1 delta range {number(min(values), True)} to {number(max(values), True)} C")
    answers["c"] = ("; ".join(text) + ". Exact matched plain/reference arms use the same support, training budget and seeds. "
                    "Reference conditioning remains capture-confounded; it cannot establish motionless-person detection.") if text else "No non-smoke paired reference measurements available."
    text = []
    for rep in ("A25", "A50m"):
        values = [p["delta"][0][0] for _, p in paired if p["experiment"] == "uplink" and p["representation"] == rep]
        if values:
            text.append(f"{rep}−A macro-F1: mean {number(statistics.mean(values), True)} C across {len(values)} model/protocol pairs; "
                        f"range {number(min(values), True)} to {number(max(values), True)} C; "
                        f"{sum(v <= -0.05 for v in values)}/{len(values)} lose ≥5 pp")
    answers["d"] = ("; ".join(text) + ". Negative deltas mean uplink loss cost. All paired arms use post-aligned source windows; "
                    "25-report/5 s inputs and masked 10 s inputs normalize delivered reports only. Calibration is held fixed. "
                    "Confounded public-data gains alone do not justify permanent 4 s posting; a labelled site cadence trial is required.") if text else "No non-smoke paired uplink measurements available."
    controls = defaultdict(list)
    for run, row in experiment_rows(experiments):
        if row["classes"] == 2:
            controls[row["protocol"]].append((run, row))
    text = []
    for name, rows in sorted(controls.items()):
        valid = [r for _, r in rows if r["control_positive"] is not None]
        if not valid:
            text.append(f"{name}: AUC unavailable")
            continue
        example = max(valid, key=lambda r: r["all"]["auc"][0])
        text.append(f"{name}: {sum(r['control_positive'] for r in valid)}/{len(valid)} positive rows; "
                    f"highest-AUC example {example['representation']}/{example['model']} F1={number(example['all']['macro_f1'][0])}, "
                    f"AUC={number(example['all']['auc'][0])}")
    answers["e"] = ("; ".join(text) + ". Positive means seed-mean pooled AUC≥0.65 AND F1≥0.60. "
                    "Empty-block/date positives demonstrate learnable recording nuisance with no occupancy change. Stand-block positives also conflate "
                    "position with time; some ESPectre dates also change rooms. All BUET and ESPectre empty/static figures remain CONFOUNDED "
                    "by the known capture design even when a negative-control model is not positive.") if text else "Drift controls are unavailable; the known capture chronology still makes all BUET/ESPectre empty/static scores CONFOUNDED."
    return answers


def intro(title):
    return [f"# {title}", "", "**Reviewer acceptance pending. Public-data only; no site validation.**", "",
            "Public datasets use S3/C3/C5/C6/ESP32 receivers in other rooms, not the owner's ESP32-C6 site. "
            "BUET is unlicensed; ESPectre is GPL-3.0. Evaluation only: **no weights or derived models may ship**.", "",
            "**" + CONFOUND + "**", "",
            "C beside a presence score, delta or session count means CONFOUNDED. Mean ± sample SD is across seeds after pooling disjoint folds "
            "inside each seed. One-seed SD is unavailable, not zero. Confusion matrices sum seeds and folds; repeated windows across seeds are not independent samples.", ""]


def answer_lines(answers):
    return ["## Answers", "", *[f"- ({key}) {value}" for key, value in answers.items()], ""]


def table(headers, rows):
    return ["| " + " | ".join(headers) + " |", "|" + "|".join("---" for _ in headers) + "|",
            *["| " + " | ".join(str(v).replace("\n", " ").replace("|", "/") for v in row) + " |" for row in rows], ""]


def primary_markdown(primary, answers):
    m = primary["metadata"]
    lines = intro("Wi-Fi HAR: compact primary benchmark")
    lines += [f"Status: **{m.get('status', 'unavailable')}**. Git HEAD: `{m.get('git_head', 'unavailable')}`. "
              f"Training fits: {m['training_fits']}; wall seconds: {m.get('wall_seconds', 'unavailable')}. "
              f"ONNX max absolute logit difference: {m.get('onnx', {}).get('max_abs_logit_diff', 'unavailable')}.", ""]
    lines += answer_lines(answers)
    rows = primary["aggregates"]
    keys = sorted({(r["split"], r["model"]) for r in rows if r["classes"] == 3})
    lookup = {(r["split"], r["model"], r["representation"], r["classes"]): r for r in rows}
    headline, sessions = [], []
    for split, model in keys:
        a, b = lookup.get((split, model, "A", 3)), lookup.get((split, model, "B", 3))
        def cell(r):
            if r is None:
                return "N/A"
            matched = get_population(r, "heuristic_matched")
            return stat(r["all"]["macro_f1"]) + " / " + " / ".join(stat(matched[k]) if matched else "N/A" for k in COMPARISON_FIELDS[1:])
        headline.append([split, model, cell(a), cell(b), str(a.get("beats_heuristic_both") if a else None) + "/" + str(b.get("beats_heuristic_both") if b else None)])
        sessions.append([split, model, session_cell(a), session_cell(a, "heuristic_matched"), session_cell(b), session_cell(b, "heuristic_matched")])
    lines += ["## Headline grouped results", "", "Each arm shows all-window macro-F1 / heuristic-matched empty FP / heuristic-matched static recall. "
              "The simultaneous-improvement flag compares strictly lower empty FP AND strictly higher static recall on common supported windows.", ""]
    lines += table(["Split", "Model", "A: F1 / FP / static recall", "B: F1 / FP / static recall", "Beats heuristic both A/B"], headline)
    lines += ["## Seed-paired B minus A", "", "Material means ≥0.05 absolute F1. All paired metrics use identical true-class support; primary A/B use the same original window ids.", ""]
    lines += table(["Split", "Model", "Classes", "F1 delta", "Empty FP delta", "Static recall delta", "Paired seeds"],
                   [[r["split"], r["model"], r["classes"], *[stat([r["delta"][0][i], r["delta"][1][i]], signed=True) for i in range(3)], r["paired_seeds"]]
                    for r in primary["paired_B_A"] if r["paired_seeds"]])
    lines += ["## Empty sessions beside window false presence", "",
              "Each cell: mean majority-nonempty / mean scored empty RECEIVER RECORDINGS across seeds; then window FP. "
              "Strict majority means >50%; a tie is not a failed session. Longer sessions get one session vote. "
              "Exact per-seed counts and counts merging BUET's paired receivers into physical sessions are in summary.json. "
              "All and heuristic-matched populations are separate; unsupported empties are never counted as successful.", ""]
    lines += table(["Split", "Model", "A all", "A matched", "B all", "B matched"], sessions)
    four = [[r["split"], r["model"], r["representation"], stat(r["all"]["macro_f1"]), "NOT VALIDATED"] for r in rows if r["classes"] == 4]
    if four:
        lines += ["## BUET four-class: NOT VALIDATED", "", "One sit session per subject. No score validates sit/stand recognition.", ""]
        lines += table(["Split", "Model", "Rep", "Macro-F1", "Status"], four)
    lines += ["## Scope and compact schema", "",
              "A uses50 consecutive 5 Hz firmware reports: eight log1p power bins, jitter, jitterSlow and its availability mask. "
              "B uses trusted-subcarrier amplitude,32 bands and200 device-clock-resampled 20 Hz samples. "
              "Both use10 s windows/2.5 s stride and per-window scalar amplitude normalization; the first5 s are warmup. "
              "BUET holds out subjects with RX pairs together and disjoint round-robin empty sessions; ESPectre holds out environments. "
              "Validation and cross-dataset selection stay in training groups, with the explicitly reserved empty calibration protocol.", "",
              "summary.json retains configuration, source/catalogue hashes, ONNX parity, errors, inventory label×group×receiver counts, "
              "split label counts, duplicate counts, all/matched seed-mean metrics, per-class precision/recall, summed confusion matrices, session counts and resources. "
              "There are no raw arrays, weights, recording-id lists or training histories in the compact outputs.", "",
              "False presences/hour counts overlapping window DECISIONS per stride-based empty time, not independent alert episodes. "
              "Macro-F1 includes all requested classes; absent-class precision/recall are zero. Static-recall improvements require scored static support.", "",
              "Latency median_ms is the median of measured fit medians; p95_upper_ms is the maximum measured fit p95, not a reconstructible global percentile. "
              "Parameter ranges and maximum recorded training process RSS are retained. R2 cached timing profiles are deduplicated.", "",
              "See EXPERIMENTS.md for drift, transport loss and reference adaptation. Calibration recordings are excluded from target scoring; "
              "unseen validation rooms reserve an empty calibration outside validation scoring. Reference shapes never use a scored test/validation recording.", "",
              "Source JSON files remain unchanged under runs/wifi-har/full-reports/. Their SHA256s are stored in the compact files. "
              "The compactor reads only the two supplied JSON files; it does not read CSI, archived Markdown, checkpoints or catalogues and does not retrain.", ""]
    if m.get("errors"):
        lines += ["Errors: " + json.dumps(m["errors"], ensure_ascii=False).replace("\n", " "), ""]
    return "\n".join(lines).rstrip("\n") + "\n"


def experiment_markdown(experiments, answers):
    lines = intro("Wi-Fi HAR: compact drift, uplink and reference experiments") + answer_lines(answers)
    for name, run in experiments["runs"].items():
        m = run["metadata"]
        lines += [f"## Run {name}", "", f"Status: **{m.get('status', 'unavailable')}**; quick={m.get('quick')}; "
                  f"training fits={m['training_fits']}; wall seconds={m.get('wall_seconds', 'unavailable')}. "
                  "Quick runs are smoke diagnostics only. Configuration and resources are retained in experiments.json.", ""]
        rows = run["aggregates"]
        lookup = {(r["experiment"], r["protocol"], r["model"], r["representation"]): r for r in rows}
        lines += ["### Drift controls", "", "Each arm shows macro-F1 / saved pooled probability AUC / positive flag. "
                  "Binary labels are capture blocks/dates, not occupancy. Positive requires pooled seed-mean AUC≥0.65 AND F1≥0.60. "
                  "Individual single-class LOSO-fold AUC is undefined; the saved AUC is pooled across held-out predictions. "
                  "Stand block also changes position; some ESPectre dates also change room.", ""]
        drift_rows = []
        for protocol, model in sorted({(r["protocol"], r["model"]) for r in rows if r["classes"] == 2}):
            values = []
            for rep in ("A", "B"):
                row = lookup.get(("drift", protocol, model, rep))
                values.append("N/A" if row is None else f"{stat(row['all']['macro_f1'], False)} / {stat(row['all']['auc'], False)} / {row['control_positive']}")
            drift_rows.append([protocol, model, *values])
        lines += table(["Control", "Model", "A: F1 / AUC / positive", "B: F1 / AUC / positive"], drift_rows)
        session_rows = []
        for experiment, reps in (("uplink", ("A", "A25", "A50m")), ("reference", ("A", "A-ref", "B", "B-ref"))):
            lines += [f"### {experiment.title()} headline", "", "Each arm shows macro-F1 / empty window FP / static recall on all its supported windows. "
                      "Original primary-A and heuristic comparisons use exactly common windows and are stored as mean vectors and seed-paired deltas in experiments.json.", ""]
            grouped, session_group = [], []
            for protocol, model in sorted({(r["protocol"], r["model"]) for r in rows if r["experiment"] == experiment}):
                group = [lookup.get((experiment, protocol, model, rep)) for rep in reps]
                grouped.append([protocol, model, *[triple(r) for r in group]])
                session_group.append([experiment + "/" + protocol, model, *[session_cell(r) for r in group], *("" for _ in range(4 - len(reps)))])
            lines += table(["Protocol", "Model", *reps], grouped)
            deltas = {(p["protocol"], p["model"], p["representation"]): p for p in run["paired_deltas"] if p["experiment"] == experiment}
            arms = reps[1:] if experiment == "uplink" else ("A-ref", "B-ref")
            lines += ["Seed-paired F1 / empty FP / static recall deltas versus the matched plain arm (candidate minus plain):", ""]
            delta_rows = []
            for protocol, model in sorted({(p[0], p[1]) for p in deltas}):
                cells = []
                for arm in arms:
                    p = deltas.get((protocol, model, arm))
                    cells.append("N/A" if not p or not p["paired_seeds"] else " / ".join(stat([p["delta"][0][i], p["delta"][1][i]], signed=True) for i in range(3)))
                delta_rows.append([protocol, model, *cells])
            lines += table(["Protocol", "Model", *[a + " minus plain" for a in arms]], delta_rows)
            session_rows.extend(session_group)
        lines += ["### Empty receiver sessions beside window FP", "",
                  "Mean failed/scored empty receiver recordings across seeds; FP is window-pooled. For uplink columns1/2/3 are A/A25/A50m; "
                  "for reference columns1/2/3/4 are A/A-ref/B/B-ref. Exact all/matched and physically grouped BUET counts are in JSON. All presence figures are C.", ""]
        lines += table(["Experiment/protocol", "Model", "Arm1", "Arm2", "Arm3", "Arm4"], session_rows)
        lines += ["### Transport and reference coverage", ""]
        queue_rows = [[dataset, q["recordings"], q["posts"], json.dumps(q["delivered_per_post_histogram"], separators=(",", ":")),
                       q["delivered_reports"], q["dropped_reports"], q["paired_windows"]] for dataset, q in run["coverage"]["queue"].items()]
        lines += table(["Scope", "Recordings", "Posts", "Delivered reports/post histogram", "Delivered reports", "Dropped reports", "Paired post windows"], queue_rows)
        lines += ["Queue totals cover each catalogue recording once, not repeated test folds. Deterministic40-line drop-oldest queue, "
                  "status1 Hz, oldest30 lines/post, retained backlog, initial post+4 s then10 s; no network latency/retries/HTTP duration or final flush. "
                  "Only contiguous exactly25-report posts enter paired A/A25/A50m arms. A25/A50m normalization never sees missing amplitudes. "
                  "Post-aligned decisions use10 s in the per-hour denominator; primary/reference use2.5 s.", "",
                  "Reference means use only the exact calibration recording's per-window-normalized amplitude shape. Test uses primary fold.calibration; "
                  "training uses role-ordered training empties; validation reserves an empty session outside scoring. "
                  "Missing references drop and count unsupported windows. Plain and reference arms use identical supported data; "
                  "the additional validation reservation differs from the original primary protocol.", ""]
        coverage_rows = []
        for fold in run["coverage"]["reference"]:
            for rep, parts in fold["representations"].items():
                coverage_rows.append([fold["fold"], rep, *[f"{parts[p]['supported_windows']}/{parts[p]['candidate_windows']}" for p in ("train", "val", "test")],
                                      parts["test"].get("heuristic_matched_windows", "N/A"), sum(fold.get("validation_reserved", {}).values())])
        lines += table(["Fold", "Base rep", "Train supported/candidate", "Val supported/candidate", "Test supported/candidate", "Test heuristic-matched", "Val reserved recordings"], coverage_rows)
        if run.get("skipped") or m.get("errors"):
            lines += ["Skipped/errors: " + json.dumps({"skipped": run.get("skipped"), "errors": m.get("errors")}, ensure_ascii=False).replace("\n", " "), ""]
    lines += ["## Interpretation and reproducibility", "",
              "Paired deltas are recomputed from saved seed confusion matrices, with equal true-class support and exact saved R2 test-window fingerprints. "
              "AUC is copied from the saved pooled probability-based AUC because logits are absent; it cannot be inferred from confusion alone. "
              "Other metric ratios and session counts are recomputed; saved redundant mean/SD fields and positive flags are not trusted.", "",
              "No rows are selected by score or truncated to fit. JSON retains all aggregate rows, per-class mean/SD precision/recall, seed-summed confusion, "
              "session counts, resource summaries and matched comparisons. Size/line limits fail explicitly before replacing output files. "
              "No raw CSI, weights, recording lists or training histories are included. See README.md for primary results and the shared generated Answers.", ""]
    return "\n".join(lines).rstrip("\n") + "\n"


def load_input(path):
    raw = Path(path).read_bytes()
    return json.loads(raw), hashlib.sha256(raw).hexdigest()


def compact_files(primary_path, experiment_path, out):
    """The only data reads are these two JSON arguments. Validate all outputs first."""
    primary_path, experiment_path, out = Path(primary_path), Path(experiment_path), Path(out)
    for path in (primary_path, experiment_path):
        if out.resolve() == path.parent.resolve() or (path.parent.name == "full-reports" and path.parent.resolve() in out.resolve().parents):
            raise ValueError("output must be outside the immutable full-report input directory")
    source, primary_hash = load_input(primary_path)
    primary = compact_primary(source)
    del source
    gc.collect()
    source, experiment_hash = load_input(experiment_path)
    experiments = compact_experiments(source)
    del source
    gc.collect()
    provenance = {"primary_json_sha256": primary_hash, "experiments_json_sha256": experiment_hash}
    primary["inputs"], experiments["inputs"] = provenance, provenance
    answers = make_answers(primary, experiments)
    primary["answers"], experiments["answers"] = answers, answers
    payloads = {"summary.json": json.dumps(primary, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n",
                "experiments.json": json.dumps(experiments, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n",
                "README.md": primary_markdown(primary, answers), "EXPERIMENTS.md": experiment_markdown(experiments, answers)}
    for name, maximum in (("summary.json", PRIMARY_BYTES), ("experiments.json", EXPERIMENT_BYTES)):
        size = len(payloads[name].encode("utf-8"))
        if size > maximum:
            raise ValueError(f"{name}: {size} bytes exceeds {maximum}; no outputs replaced")
    for name in ("README.md", "EXPERIMENTS.md"):
        lines = len(payloads[name].splitlines())
        if lines > MARKDOWN_LINES:
            raise ValueError(f"{name}: {lines} lines exceeds {MARKDOWN_LINES}; no outputs replaced")
    out.mkdir(parents=True, exist_ok=True)
    for name, text in payloads.items():
        temporary = out / (name + ".tmp")
        # Binary writes prevent Windows CRLF expansion from exceeding a byte
        # limit that was checked against the UTF-8 payload.
        temporary.write_bytes(text.encode("utf-8"))
    for name in payloads:
        os.replace(out / (name + ".tmp"), out / name)
    return {name: {"bytes": len(text.encode("utf-8")), "lines": len(text.splitlines())} for name, text in payloads.items()}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--primary", type=Path, required=True)
    parser.add_argument("--experiments", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        sizes = compact_files(args.primary, args.experiments, args.out)
    except Exception as error:
        print(f"Compaction failed: {type(error).__name__}: {error}")
        return 1
    for name, size in sizes.items():
        print(f"Wrote {args.out / name}: {size['bytes']} bytes, {size['lines']} lines")
    print("PASS: size/line bounds; saved measurements only; no retraining; full reports unchanged")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

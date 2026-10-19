"""Measured-only experiment reports, with capture confounding beside each score."""
import json
import hashlib
import os
from pathlib import Path

import numpy as np

from .controls import binary_auc
from .experiment_support import measured
from .report import clean

CONFOUND = ("CONFOUNDED: BUET empties were in one 15-minute block, sit/stand 16–93 minutes later, "
            "and nine of twelve walks approximately 4.7 days earlier (phase 2); ESPectre empties mostly "
            "differ in date from same-date static/motion pairs. Capture chronology is reviewer-provided "
            "pc_monotonic_ns evidence; this code does not independently remeasure the raw CSV chronology. "
            "Neither corpus establishes stationary-person detection. Negative controls test learnable drift; "
            "failure of a small control model cannot remove the known design confound.")


def comparisons(row, records, owners):
    indices, y, pred, actual = row["_indices"], row["_y"], row["_pred"], row["_actual"]
    result = {}
    for key in ("primary_A", "heuristic", "lossy_heuristic"):
        baseline = row.get("_" + key)
        if baseline is None:
            continue
        supported = baseline >= 0
        if not supported.any():
            result[key] = {"status": "UNSUPPORTED", "common_windows": 0, "candidate_windows": len(indices)}
            continue
        other = baseline[supported]
        if row["classes"] == 2:
            # Primary HAR decisions have different semantics. Do not pretend
            # an occupied decision was trained to predict a late capture block.
            result[key] = {"status": "DIFFERENT LABEL SEMANTICS; diagnostic association only",
                           "common_windows": int(supported.sum()), "candidate_windows": len(indices),
                           "primary_actual_HAR": measured(actual[supported], other, owners[indices[supported]], records, 3),
                           "nonempty_decision_association_with_control_label_auc": binary_auc(y[supported], (other != 0).astype(float)),
                           "control_model_on_common": measured(y[supported], pred[supported], owners[indices[supported]], records, 2,
                                                               row["_prob1"][supported])}
        else:
            candidate = measured(y[supported], pred[supported], owners[indices[supported]], records, 3, stride_seconds=row["stride_seconds"])
            base = measured(y[supported], other, owners[indices[supported]], records, 3, stride_seconds=row["stride_seconds"])
            cm, bm = candidate["overall"], base["overall"]
            both = None
            if cm["empty_false_presence_rate"] is not None and bm["empty_false_presence_rate"] is not None and cm["class_support"][1] and bm["class_support"][1]:
                both = cm["empty_false_presence_rate"] < bm["empty_false_presence_rate"] and cm["static_recall"] > bm["static_recall"]
            result[key] = {"status": "CONFOUNDED", "common_windows": int(supported.sum()), "candidate_windows": len(indices),
                           "candidate": candidate, "baseline": base, "macro_f1_delta": cm["macro_f1"] - bm["macro_f1"],
                           "beats_on_empty_FP_and_static_recall": both}
    return result


def pool(rows, records, owners):
    grouped = {}
    for row in rows:
        key = (row["experiment"], row["protocol"], row["representation"], row["model"], row["classes"])
        grouped.setdefault(key, {}).setdefault(row["seed"], []).append(row)
    output = []
    for key, seeds in sorted(grouped.items()):
        experiment, protocol, representation, model, classes = key
        entries = []
        for seed, members in sorted(seeds.items()):
            row = {k: members[0][k] for k in ("classes", "stride_seconds")}
            for name in ("_indices", "_y", "_pred", "_actual", "_prob1", "_primary_A", "_heuristic", "_lossy_heuristic"):
                if all(name in member for member in members):
                    row[name] = np.concatenate([member[name] for member in members])
            if len(np.unique(row["_indices"])) != len(row["_indices"]):
                raise ValueError("pooled test windows overlap across folds")
            metrics = measured(row["_y"], row["_pred"], owners[row["_indices"]], records, classes,
                               row.get("_prob1"), row["stride_seconds"])
            entries.append({"seed": seed, "folds": len(members),
                            "test_window_ids_sha256": hashlib.sha256(np.sort(row["_indices"]).astype("<i8").tobytes()).hexdigest(),
                            "metrics": metrics, "comparisons": comparisons(row, records, owners)})
        mean_sd = {}
        for metric in ("macro_f1", "accuracy", "auc", "empty_false_presence_rate", "static_recall"):
            values = [e["metrics"]["overall"][metric] for e in entries if e["metrics"]["overall"][metric] is not None]
            mean_sd[metric] = {"mean": float(np.mean(values)), "sd": float(np.std(values, ddof=1)) if len(values) > 1 else None,
                               "seeds": len(values)} if values else None
        control_positive = None
        if classes == 2 and mean_sd["auc"] is not None and mean_sd["macro_f1"] is not None:
            control_positive = mean_sd["auc"]["mean"] >= 0.65 and mean_sd["macro_f1"]["mean"] >= 0.60
        output.append({"experiment": experiment, "protocol": protocol, "representation": representation, "model": model,
                       "classes": classes, "seeds": entries, "mean_sd": mean_sd,
                       "confound_status": "NEGATIVE CONTROL; NOT PRESENCE" if classes == 2 else "CONFOUNDED",
                       "above_chance_control": control_positive})
    # Paired R2 fits use the same training windows, epochs/seeds and test ids.
    for candidate in output:
        if candidate["classes"] != 3:
            continue
        base_rep = {"A25": "A", "A50m": "A", "A-ref": "A", "B-ref": "B"}.get(candidate["representation"])
        baseline = next((r for r in output if r["experiment"] == candidate["experiment"] and r["protocol"] == candidate["protocol"]
                         and r["model"] == candidate["model"] and r["representation"] == base_rep), None)
        if baseline:
            deltas = []
            for value in candidate["seeds"]:
                other = next((r for r in baseline["seeds"] if r["seed"] == value["seed"]), None)
                if other and value["folds"] == other["folds"] and value["test_window_ids_sha256"] == other["test_window_ids_sha256"]:
                    deltas.append(value["metrics"]["overall"]["macro_f1"] - other["metrics"]["overall"]["macro_f1"])
            candidate["paired_R2_baseline"] = {"representation": base_rep, "macro_f1_delta_mean": float(np.mean(deltas)) if deltas else None,
                                               "macro_f1_delta_sd": float(np.std(deltas, ddof=1)) if len(deltas) > 1 else None,
                                               "paired_seeds": len(deltas), "confound_status": "CONFOUNDED"}
    return output


def atomic_json(path, value):
    path = Path(path)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(clean(value), indent=2, allow_nan=False), encoding="utf-8")
    os.replace(temporary, path)


def annotate_primary_readme(report_dir, primary_run):
    """Call after the primary run finishes; preserve every measured numeric value."""
    summary_path, path = report_dir / "summary.json", report_dir / "README.md"
    if not summary_path.exists() or not path.exists():
        return "DEFERRED: primary report unavailable"
    primary = json.loads(summary_path.read_text(encoding="utf-8"))
    if primary.get("run_id") != primary_run or primary.get("status") == "RUNNING":
        return "DEFERRED: primary report differs or primary benchmark is still RUNNING"
    text = path.read_text(encoding="utf-8")
    if "<!-- WIFI-R2-CONFOUND -->" in text:
        pending = "Round-two controls are pending execution; EXPERIMENTS.md will contain their measured results."
        if pending in text:
            if path.read_text(encoding="utf-8") != text or json.loads(summary_path.read_text(encoding="utf-8")).get("status") == "RUNNING":
                return "DEFERRED: primary report changed during annotation"
            path.write_text(text.replace(pending, "See EXPERIMENTS.md for measured negative controls and matched comparisons."), encoding="utf-8")
            return "UPDATED EXPERIMENTS LINK; measured values preserved"
        return "ALREADY ANNOTATED"
    lines = text.splitlines()
    lines[1:1] = ["", "<!-- WIFI-R2-CONFOUND -->", "**" + CONFOUND + "**", "See EXPERIMENTS.md for measured negative controls and matched comparisons.", ""]
    score_columns = ()
    for i, line in enumerate(lines):
        if line.startswith("| Split | Rep | Model | Macro-F1"):
            score_columns = (4, 5, 6)
            continue
        if line.startswith(("| Split | Model | B minus A F1", "| Representation | Model | Macro-F1")):
            score_columns = (3,)
            continue
        if not line.startswith("|"):
            score_columns = ()
        if score_columns and line.startswith("| ") and not line.startswith("|---"):
            cells = line.split("|")
            if len(cells) > max(score_columns) + 1:
                for column in score_columns:
                    cells[column] = cells[column].strip() + " [CONFOUNDED] "
                lines[i] = "|".join(cells)
    # Refuse to overwrite a report regenerated between read and write.
    if json.loads(summary_path.read_text(encoding="utf-8")).get("status") == "RUNNING" or path.read_text(encoding="utf-8") != text:
        return "DEFERRED: primary report changed during annotation"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return "ANNOTATED; measured values preserved"


def write_experiments(destination, summary):
    destination.mkdir(parents=True, exist_ok=True)
    target = destination / "experiments.json"
    previous = json.loads(target.read_text(encoding="utf-8")) if target.exists() else {"task": "WIFI-V3-T1-R2", "runs": {}}
    previous["runs"][summary["run_id"]] = clean(summary)
    atomic_json(target, previous)
    lines = ["# Wi-Fi HAR round-two experiments", "", "Reviewer acceptance pending. **" + CONFOUND + "**", "",
             "Public S3/C3/C5/C6/ESP32 receivers in other rooms, not the owner's ESP32-C6 site. "
             "BUET is unlicensed, ESPectre GPL-3.0; evaluation only. No weights or derived models may ship.", "",
             "Questions: drift tests temporal/session information without changing occupancy; uplink tests loss of CSI at 10 s posts; "
             "reference tests giving learned models the heuristic's empty shape. Gains remain CONFOUNDED and cannot demonstrate presence detection.", "",
             "Control-positive criterion fixed before fitting: pooled mean AUC ≥0.65 AND macro-F1 ≥0.60. "
             "This is a descriptive flag, not a significance test or independent confidence interval. Single-class fold AUC is unavailable. "
             "Stand block also changes position; some ESPectre dates also change room. These controls do not isolate time from geometry.", ""]
    def value(v, confounded=False):
        if v is None:
            return "N/A"
        return f"{v:.4f}" + (" [CONFOUNDED]" if confounded else "")
    def compact_comparison(comparison):
        # Full per-session comparator breakdown stays in experiments.json.
        return {k: ({"overall": v["overall"], "confound_status": v.get("confound_status"),
                     "label_semantics": v.get("label_semantics")} if isinstance(v, dict) and "overall" in v else v)
                for k, v in comparison.items()}
    for run in previous["runs"].values():
        lines += [f"## Run {run['run_id']}", "", f"Status: **{run['status']}**; quick={run['quick']}. "
                  "Quick results are smoke diagnostics, never benchmark evidence.", "", "```json", json.dumps(run["config"], indent=2), "```", ""]
        lines.extend("- " + n for n in run.get("notes", []))
        lines += ["", "### Pooled held-out predictions", "",
                  "| Experiment / protocol | Rep / model | Seeds | Macro-F1 mean ± SD | AUC mean ± SD | Empty FP mean | Static recall mean | Control positive |",
                  "|---|---|---:|---|---|---|---|---|"]
        for row in run.get("pooled", []):
            def formatted(metric):
                m = row["mean_sd"][metric]
                return "N/A" if m is None else value(m["mean"], row["classes"] == 3) + " ± " + value(m["sd"])
            lines.append(f"| {row['experiment']} / {row['protocol']} | {row['representation']} / {row['model']} | {len(row['seeds'])} | "
                         f"{formatted('macro_f1')} | {formatted('auc')} | {formatted('empty_false_presence_rate')} | {formatted('static_recall')} | "
                         f"{row['above_chance_control'] if row['above_chance_control'] is not None else 'N/A'} |")
            if row.get("paired_R2_baseline"):
                delta = row["paired_R2_baseline"]
                lines += [f"\nPaired R2 {row['representation']} versus {delta['representation']} ({row['protocol']}, {row['model']}): "
                          f"F1 delta {value(delta['macro_f1_delta_mean'], True)}, paired seeds={delta['paired_seeds']}.\n"]
        lines += ["", "A cadence penalty of five percentage points is a descriptive material difference, not a deployment gate. "
                  "Any public-data loss supports a labelled site comparison of4 s versus10 s; it alone cannot justify permanent4 s operation. "
                  "Reference gains also remain confounded by capture time and cannot establish stationary-person detection.", "",
                  "### Pooled per-seed precision/recall, confusion and matched comparators", ""]
        for row in run.get("pooled", []):
            for seed in row["seeds"]:
                lines += [f"#### {row['experiment']} / {row['protocol']} / {row['representation']} / {row['model']} / seed {seed['seed']}", "",
                          "Presence metrics in this block are **CONFOUNDED**; control-class metrics are not occupancy.", "", "```json",
                          json.dumps({"overall": seed["metrics"]["overall"], "folds": seed["folds"],
                                      "comparisons": {k: compact_comparison(v) for k, v in seed["comparisons"].items()}}, indent=2), "```", ""]
        lines += ["", "### Per-fold and per-seed metrics", "",
                  "P/R arrays and confusion rows follow class order empty/static/motion, or the explicitly listed binary control names. "
                  "Control empty-FP/static recall are N/A because neither binary label means occupancy. "
                  "Macro-F1 includes zeros for absent classes; consult class support. Windows overlap except the post-aligned uplink arm.", ""]
        for row in run.get("results", []):
            m = row["metrics"]["overall"]
            lines += [f"#### {row['experiment']} / {row['fold']} / {row['representation']} / {row['model']} / seed {row['seed']}", "",
                      f"Windows={m['windows']}; support={m['class_support']}; macro-F1={value(m['macro_f1'], row['classes'] == 3)}; "
                      f"AUC={value(m['auc'])}; empty FP={value(m['empty_false_presence_rate'], True)}; static recall={value(m['static_recall'], True)}.", "",
                      f"Precision={m['precision']}; recall={m['recall']}; confusion={m['confusion']}.", "",
                      "Comparisons on exactly common window ids (support counts explicit):", "", "```json",
                      json.dumps({k: compact_comparison(v) for k, v in row.get("comparisons", {}).items()}, indent=2), "```", ""]
        lines += ["### Execution and coverage", "", "```json", json.dumps({k: run.get(k) for k in ("coverage", "skipped", "errors", "primary_readme_annotation")}, indent=2), "```", ""]
        if not run.get("results"):
            lines += ["No measured model results in this run.", ""]
    (destination / "EXPERIMENTS.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

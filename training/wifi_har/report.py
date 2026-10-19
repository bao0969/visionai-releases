"""Write aggregate-only, explicitly provisional research reports."""
import json

import numpy as np

from .metrics import breakdown


def protocol(name):
    if name.startswith("buet_loso"):
        return "buet_loso"
    if name.startswith("espectre_loeo"):
        return "espectre_loeo"
    return name


def aggregate(results, records):
    """Pool disjoint test folds within seed, then summarize independent seeds."""
    groups = {}
    for row in results:
        key = (protocol(row["fold"]), row["representation"], row["model"], row["classes"])
        groups.setdefault(key, {}).setdefault(row["seed"], []).append(row)
    output = []
    for (split, representation, model, classes), seeds in sorted(groups.items()):
        per_seed = []
        for seed, rows in sorted(seeds.items()):
            y = np.concatenate([r["_y"] for r in rows])
            p = np.concatenate([r["_pred"] for r in rows])
            owners = np.concatenate([r["_owners"] for r in rows])
            match = np.concatenate([r["_matched"] for r in rows])
            per_seed.append({"seed": seed, "all": breakdown(y, p, owners, records, classes),
                             "heuristic_matched": breakdown(y[match], p[match], owners[match], records, classes) if match.any() else None})
        mean_sd = {}
        for population in ("all", "heuristic_matched"):
            mean_sd[population] = {}
            for metric in ("accuracy", "macro_f1", "static_recall", "empty_false_presence_rate",
                           "false_presence_window_decisions_per_hour"):
                values = [s[population]["overall"][metric] for s in per_seed if s[population] is not None
                          and s[population]["overall"][metric] is not None]
                mean_sd[population][metric] = {"mean": float(np.mean(values)), "sd": float(np.std(values, ddof=1)) if len(values) > 1 else 0.0} if values else None
        output.append({"split": split, "representation": representation, "model": model, "classes": classes,
                       "status": "NOT VALIDATED" if classes == 4 else "PUBLIC DATA ONLY",
                       "seeds": per_seed, "mean_sd": mean_sd})
    # Strictly simultaneous improvement on the common scored windows.
    for row in output:
        base = next((r for r in output if r["split"] == row["split"] and r["model"] == "heuristic"
                     and r["classes"] == 3 and r["representation"] == row["representation"]), None)
        candidate = row["mean_sd"]["heuristic_matched"]
        baseline = base["mean_sd"]["all"] if base else None
        if (row["classes"] == 3 and row["model"] != "heuristic" and baseline
                and baseline["static_recall"] and baseline["empty_false_presence_rate"]
                and candidate["static_recall"] and candidate["empty_false_presence_rate"]):
            row["beats_heuristic_both"] = (candidate["static_recall"]["mean"] > baseline["static_recall"]["mean"]
                                           and candidate["empty_false_presence_rate"]["mean"] < baseline["empty_false_presence_rate"]["mean"])
        else:
            row["beats_heuristic_both"] = None
        other = next((r for r in output if r["split"] == row["split"] and r["model"] == row["model"]
                      and r["classes"] == row["classes"] and r["representation"] == "A"), None)
        if row["representation"] == "B" and other:
            row["B_minus_A_macro_f1"] = row["mean_sd"]["all"]["macro_f1"]["mean"] - other["mean_sd"]["all"]["macro_f1"]["mean"]
            row["B_materially_better_5pp"] = row["B_minus_A_macro_f1"] >= 0.05
    return output


def clean(value):
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items() if not k.startswith("_")}
    if isinstance(value, list):
        return [clean(v) for v in value]
    if isinstance(value, np.generic):
        return value.item()
    return value


def write_report(path, summary):
    path.mkdir(parents=True, exist_ok=True)
    (path / "summary.json").write_text(json.dumps(clean(summary), indent=2, allow_nan=False), encoding="utf-8")
    lines = ["# WIFI-V3-T1 public CSI benchmark", "", f"Execution status: **{summary['status']}**. Reviewer acceptance is pending.", "",
             "Public datasets (S3/C3/C5/C6/ESP32 receivers, other rooms), not the owner's ESP32-C6 site. "
             "No weights or derived models may ship: BUET has no licence; ESPectre is GPL-3.0. Evaluation only.", "",
             "## Primary grouped results", "",
             "Values are mean ± sample SD across seeds, with test folds pooled inside each seed. "
             "F1 uses all matched A/B windows; empty FP and static recall below use the heuristic-supported subset. "
             "The comparison column requires strictly lower empty FP AND strictly higher static recall.", "",
             "| Split | Rep | Model | Macro-F1 | Empty FP (matched) | Static recall (matched) | Beats heuristic on both |",
             "|---|---|---|---:|---:|---:|---|"]
    def fmt(value):
        return "unavailable" if value is None else f"{value['mean']:.3f} ± {value['sd']:.3f}"
    for row in summary.get("aggregates", []):
        if row["classes"] != 3:
            continue
        m = row["mean_sd"]
        lines.append(f"| {row['split']} | {row['representation']} | {row['model']} | {fmt(m['all']['macro_f1'])} | "
                     f"{fmt(m['heuristic_matched']['empty_false_presence_rate'])} | {fmt(m['heuristic_matched']['static_recall'])} | "
                     f"{row['beats_heuristic_both']} |")
    lines += ["", "## Representation comparison", "", "Material improvement was fixed at +0.05 absolute macro-F1 before scoring. Same model, split, seeds and scored windows.", "",
              "| Split | Model | B minus A F1 | Material (≥5 pp) |", "|---|---|---:|---|"]
    for row in summary.get("aggregates", []):
        if row["classes"] == 3 and row["representation"] == "B" and row["model"] != "heuristic" and "B_minus_A_macro_f1" in row:
            lines.append(f"| {row['split']} | {row['model']} | {row['B_minus_A_macro_f1']:.3f} | {row['B_materially_better_5pp']} |")
    lines += ["", "## Secondary BUET four-class: NOT VALIDATED", "", "One sit session per subject. This task is NOT VALIDATED regardless of score. The heuristic cannot distinguish sit from stand.", "",
              "| Representation | Model | Macro-F1 |", "|---|---|---:|"]
    for row in summary.get("aggregates", []):
        if row["classes"] == 4:
            lines.append(f"| {row['representation']} | {row['model']} | {fmt(row['mean_sd']['all']['macro_f1'])} |")
    lines += ["", "## Protocol and limitations", ""]
    lines.extend(f"- {line}" for line in summary.get("limitations", []))
    lines += ["", "The summary contains inventory label × subject/environment × receiver counts, catalogue/raw/report SHA256s, "
              "all split recording ids, per-session metrics, confusion matrices, precision/recall, per-seed results, "
              "batch-one latency and training process RSS. No raw CSI, window arrays, weights or per-window predictions are in this report.", "",
              "## Errors and unavailable checks", ""]
    lines.extend(f"- `{e}`" for e in summary.get("errors", []))
    lines += ["", "## Reproduction", "", "Use the existing CPU Python environment; install no dependencies. Run from repository root.", "",
              "```powershell", "python -m pytest tests/test_wifi_har.py -q -p no:cacheprovider --basetemp runs/wifi-har/pytest",
              "& C:/Users/DP-IT/AppData/Local/Temp/ruffv/Scripts/ruff.exe check training/wifi_har tests/test_wifi_har.py",
              "python -m training.wifi_har --quick --run-id smoke-20261019",
              "python -m training.wifi_har --run-id full-20261019",
              "# Continue that exact configuration without rescoring completed fits:",
              "python -m training.wifi_har --run-id full-20261019 --resume", "```",
              "", "Defaults: six neural epochs, twenty logistic epochs, three neural seeds, 1,536 randomly sampled training windows/epoch. "
              "Every validation and test window is retained. Quick uses one fold, one epoch and 128 training windows/epoch; its scores are smoke diagnostics only."]
    if not summary.get("aggregates"):
        lines += ["", "**No measured model results are available. No learned-versus-heuristic or B-versus-A conclusion can be drawn.**"]
    else:
        improvements = [r for r in summary["aggregates"] if r["classes"] == 3 and r.get("beats_heuristic_both")]
        material = [r for r in summary["aggregates"] if r["classes"] == 3 and r.get("B_materially_better_5pp") and r["model"] != "heuristic"]
        lines += ["", f"Measured simultaneous improvements: {len(improvements)} model/representation/protocol rows. "
                  f"Material B gains: {len(material)} model/protocol rows. "
                  "A consistent grouped B gain would support testing richer firmware uplink/local inference; absent gains in these "
                  "small CPU models do not establish a hardware limit. Model choice and firmware changes require labelled site evidence. "
                  "Any grouped score ≥90% macro-F1 is public-data only and does not qualify the owner's site."]
    (path / "README.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

"""Round two: python -m training.wifi_har.experiments --experiment all [--quick]."""
from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
from pathlib import Path
import subprocess
import time

import numpy as np
import torch

from .controls import build_controls
from .data import ROOT, duplicate_audit, inventory, load_windows, sha256, window_hashes
from .experiment_report import CONFOUND, annotate_primary_readme, atomic_json, comparisons, pool, write_experiments
from .experiment_support import PrimaryStore, fit_augmentation, lossy_engine_states, measured
from .models import MODELS
from .reference import make_reference_plan, reference_windows
from .report import clean, protocol
from .splits import assert_disjoint, build_folds
from .train import fit, latency, logits
from .uplink import post_windows


@dataclass
class Task:
    experiment: str
    protocol: str
    fold: object
    representation: str
    hz: int
    classes: int
    parts: dict
    labels: np.ndarray
    group_records: list
    stride_seconds: float = 2.5
    lossy: object = None


def basic_parts(fold, values, owners, eligible=None):
    eligible = np.arange(len(owners)) if eligible is None else eligible
    parts = {}
    for split in ("train", "val", "test"):
        rows = np.flatnonzero(np.isin(owners[eligible], getattr(fold, split)))
        parts[split] = {"indices": eligible[rows], "x": values[rows]}
    return parts


def task_stream(experiment, quick, records, folds, arrays, owners, starts, data_root, run, primary, summary):
    selected = ("drift", "uplink", "reference") if experiment == "all" else (experiment,)
    primary_labels = np.asarray([r.label for r in records])[owners]
    if "drift" in selected:
        controls = build_controls(records, data_root)
        for control in controls:
            summary["notes"].append(f"{control.name}: {control.notes}")
            summary["coverage"].append({"experiment": "drift", "control": control.name,
                                        "recordings": [records[i].id for i in control.labels],
                                        "class_names": control.class_names, "folds": len(control.folds)})
            if not control.folds:
                summary["skipped"].append({"experiment": "drift", "control": control.name, "reason": "insufficient eligible groups"})
            label_by_owner = np.full(len(records), -1, int)
            for i, label in control.labels.items():
                label_by_owner[i] = label
            labels = label_by_owner[owners]
            for fold in control.folds[:1] if quick else control.folds:
                for rep in ("A", "B"):
                    yield Task("drift", control.name, fold, rep, 5 if rep == "A" else 20, 2,
                               basic_parts(fold, arrays[rep], owners), labels, control.records)
    if "uplink" in selected:
        packed = post_windows(records, owners, starts, arrays["A"])
        summary["coverage"].append({"experiment": "uplink", "paired_post_windows": len(packed["indices"]), "recordings": packed["audit"]})
        summary["notes"].append("Uplink: status 1 Hz, queue40/drop-oldest, drain oldest30 including status, retain backlog; initial post +4 s then10 s. "
                                "No latency/retries/HTTP duration; no final flush. Only contiguous exactly25-report posts enter A25; "
                                "other post sizes are counted and excluded from ALL paired arms. A50m is50 slots + delivery mask. "
                                "Observed-only normalization; dropped amplitudes never influence A25/A50m. Paired post windows are ~10 s apart, "
                                "so false window decisions/hour uses10 s here, not the primary2.5 s. "
                                "R2 A/A25/A50m use the same selected train/validation/test window ids and R2 config. "
                                "Original primary A used denser training windows and a different epoch budget; it is an additional comparator.")
        for fold in folds[:1] if quick else folds:
            states = lossy_engine_states(records, fold, packed["delivered"], run)
            for rep in ("A", "A25", "A50m"):
                yield Task("uplink", protocol(fold.name), fold, rep, 5, 3,
                           basic_parts(fold, packed[rep], owners, packed["indices"]), primary_labels, records, 10.0,
                           (states, packed["slots"]))
    if "reference" in selected:
        summary["notes"].append("Reference: test shapes use EXACT primary fold.calibration ids, including reserved target calibration. "
                                "Training references use role-ordered training empty recordings only; unsupported rooms drop. "
                                "Unseen validation rooms reserve a role-ordered empty session BEFORE scoring, paired RX together, "
                                "and no reference session may remain in test or validation. This validation adaptation is explicit and "
                                "differs from the primary validation population. Training calibration windows may be training examples; "
                                "they are never validation/test examples. Shapes use only normalized amplitude windows from their calibration. "
                                "A-ref=11 plain +8 residual channels; B-ref=32 plain +32 residual channels. "
                                "Plain R2 A/B arms use the SAME supported train/val/test ids as their reference arms. "
                                "Test scoring additionally requires original heuristic coverage.")
        for fold in folds[:1] if quick else folds:
            plan = make_reference_plan(records, fold)
            values, audit = reference_windows(records, plan, arrays, owners)
            summary["coverage"].append({"experiment": "reference", "fold": fold.name, "representations": audit,
                                        "validation_reserved": [records[i].id for i in plan.validation_reserved]})
            for base in ("A", "B"):
                test_indices = values[base]["test"]["indices"]
                matched = primary.heuristic(fold.name, test_indices) >= 0
                for rep in (base, base + "-ref"):
                    feature = "reference" if rep.endswith("-ref") else "plain"
                    parts = {k: {"indices": v["indices"], "x": v[feature]} for k, v in values[base].items()}
                    parts["test"] = {"indices": parts["test"]["indices"][matched], "x": parts["test"]["x"][matched]}
                    summary["coverage"].append({"experiment": "reference", "fold": fold.name, "representation": rep,
                                                "reference_supported_test": len(test_indices), "heuristic_matched_test": int(matched.sum())})
                    yield Task("reference", protocol(fold.name), plan.fold, rep, 5 if base == "A" else 20, 3,
                               parts, primary_labels, records)


def task_audit(task, records, owners):
    assert_disjoint(task.group_records, task.fold)
    partitions, hashes = {}, []
    for split, part in task.parts.items():
        indices, values = part["indices"], part["x"]
        if len(values) != len(indices) or not np.isin(owners[indices], getattr(task.fold, split)).all():
            raise ValueError("window crossed the assigned session partition")
        partitions[split] = np.arange(len(hashes), len(hashes) + len(values))
        hashes.extend(window_hashes(values))
    duplicates = duplicate_audit(hashes, partitions)
    if duplicates:
        raise ValueError(f"cross-split duplicate windows: {task.fold.name}/{task.representation}: {len(duplicates)}")
    return {"experiment": task.experiment, "fold": task.fold.name, "representation": task.representation,
            "identical_windows_across_splits": duplicates,
            "partitions": {split: {"recordings": sorted({records[owners[i]].id for i in part["indices"]}),
                                    "windows": len(part["indices"]),
                                    "class_support": np.bincount(task.labels[part["indices"]], minlength=task.classes).tolist()}
                           for split, part in task.parts.items()}}


def run_task(task, records, owners, primary, run, config, quick, resume, deadline, summary, rows, timing_cache):
    audit = task_audit(task, records, owners)
    summary["split_audits"].append(audit)
    counts = audit["partitions"]
    if any(not p["windows"] for p in counts.values()) or any(n == 0 for n in counts["train"]["class_support"]):
        summary["skipped"].append({"experiment": task.experiment, "fold": task.fold.name, "representation": task.representation,
                                    "reason": "empty partition or missing training class after support filtering", "counts": counts})
        return
    x = {k: torch.from_numpy(v["x"]) for k, v in task.parts.items()}
    y = {k: torch.from_numpy(task.labels[v["indices"]]).long() for k, v in task.parts.items()}
    indices = task.parts["test"]["indices"]
    actual = np.asarray([r.label for r in records])[owners[indices]]
    heuristic = primary.heuristic_oof(indices) if task.classes == 2 else primary.heuristic(task.fold.name, indices)
    lossy = primary.heuristic(task.fold.name, indices, states=task.lossy[0], slots=task.lossy[1]) if task.lossy is not None else None
    for kind in (("logistic", "cnn") if quick else MODELS):
        for seed in ([17] if kind == "logistic" or quick else config["neural_seeds"]):
            if time.monotonic() >= deadline:
                raise TimeoutError("R2 wall-time training budget exhausted; measured partial results retained")
            key = f"{task.experiment}-{task.protocol}-{task.fold.name}-{task.representation}-{kind}-{seed}"
            completed, prediction_file = run / f"{key}-completed.json", run / f"{key}-predictions.npz"
            if resume and completed.exists():
                row = json.loads(completed.read_text(encoding="utf-8"))
                with np.load(prediction_file, allow_pickle=False) as saved:
                    row.update({name: saved[name] for name in saved.files})
                if not np.array_equal(row["_indices"], indices):
                    raise ValueError("completed R2 score's test ids differ")
                rows.append(row)
                print(f"resume-score {key}", flush=True)
                continue
            print(f"fit {key}", flush=True)
            with fit_augmentation(task.representation):
                model, metadata = fit(kind, x["train"], y["train"], x["val"], y["val"], task.classes, task.hz,
                                      seed, config, run / f"{key}.pt", run / "log.jsonl", resume, deadline)
            scores = logits(model, x["test"])
            probability = np.exp(scores - scores.max(axis=1, keepdims=True))
            probability /= probability.sum(axis=1, keepdims=True)
            prediction = scores.argmax(1)
            timing_key = (kind, task.representation, task.classes)
            if timing_key not in timing_cache:
                timing_cache[timing_key] = {**latency(model, x["test"]), "source_fit": key,
                                            "scope": "representative first fit per architecture/representation/classes; reused, not remeasured per fold/seed"}
            baseline = primary.oof(kind, seed, indices) if task.classes == 2 else primary.predictions(task.fold.name, kind, seed, indices)
            row = {"experiment": task.experiment, "protocol": task.protocol, "fold": task.fold.name,
                   "representation": task.representation, "model": kind, "seed": seed, "classes": task.classes,
                   "stride_seconds": task.stride_seconds, "confound_status": "NEGATIVE CONTROL; NOT PRESENCE" if task.classes == 2 else "CONFOUNDED",
                   "metrics": measured(y["test"].numpy(), prediction, owners[indices], records, task.classes,
                                       probability[:, 1], task.stride_seconds),
                   "latency": timing_cache[timing_key], **metadata,
                   "_indices": indices, "_y": y["test"].numpy(), "_pred": prediction, "_prob1": probability[:, 1],
                   "_actual": actual, "_primary_A": baseline, "_heuristic": heuristic}
            if lossy is not None:
                row["_lossy_heuristic"] = lossy
            row["comparisons"] = comparisons(row, records, owners)
            np.savez(prediction_file, **{name: value for name, value in row.items() if name.startswith("_")})
            atomic_json(completed, row)
            rows.append(row)
            with (run / "log.jsonl").open("a", encoding="utf-8") as f:
                f.write(json.dumps({"event": "evaluated", "fit": key, "macro_f1": row["metrics"]["overall"]["macro_f1"],
                                    "auc": row["metrics"]["overall"]["auc"], "confound_status": row["confound_status"]}) + "\n")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--experiment", choices=("drift", "uplink", "reference", "all"), default="all")
    parser.add_argument("--quick", action="store_true")
    parser.add_argument("--run-id", default="r2-20261019")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--data-root", type=Path, default=Path("C:/Users/DP-IT/Downloads/du-an-data/wifi-csi"))
    parser.add_argument("--primary-run-id", default="full-20261019")
    args = parser.parse_args(argv)
    for name in (args.run_id, args.primary_run_id):
        if not name or any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_" for c in name):
            parser.error("run ids must be simple filenames")
    run_name = ("quick-" if args.quick else "") + args.run_id
    run = ROOT / "runs/wifi-har" / run_name
    primary_dir = ROOT / "runs/wifi-har" / args.primary_run_id
    if run == primary_dir:
        parser.error("R2 run-id must differ from the primary run-id")
    run.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    deadline = started + (165 if args.quick else 2380)  # reserve output time inside180/2400 s.
    config = {"epochs": 1 if args.quick else 3, "logistic_epochs": 1 if args.quick else 8, "patience": 2,
              "batch_size": 128, "epoch_windows": 64 if args.quick else 768, "lr": 0.003,
              "neural_seeds": [17] if args.quick else [17, 29, 43], "threads": 8,
              "augmentation": "r2-mask-preserving-reference-consistent-v1", "control_positive_auc": 0.65,
              "control_positive_macro_f1": 0.60}
    summary = {"run_id": run_name, "experiment": args.experiment, "status": "RUNNING", "quick": args.quick,
               "config": config, "primary_run": args.primary_run_id, "errors": [], "skipped": [], "coverage": [],
               "split_audits": [], "notes": [CONFOUND,
                   "No frozen primary module or exporter is modified. Full experiments should run AFTER the primary CPU job ends.",
                   "To bound all three experiments inside40 minutes, R2 fixes three neural epochs/eight logistic epochs and768 train windows/epoch "
                   "instead of primary six/twenty and1536; neural seeds remain17/29/43. Quick uses only logistic/CNN, one fold per control/protocol, "
                   "one seed/epoch and64 train windows. This is a preregistered CPU reduction, not test-score tuning.",
                   "Class-weighted CE, optimizer, warmup/cosine, early stopping, models and checkpoints reuse unchanged fit(). "
                   "Only the process-local training augmentation hook changes: masks remain binary, unobserved A50m slots remain zero, "
                   "and reference residuals are recomputed against the fixed shape after plain-window augmentation. Validation/test stay untouched.",
                   "OOF primary A decisions are read from saved files; no primary learned model is rescored. Control labels differ from HAR, "
                   "so baseline comparisons there report actual-label HAR plus association AUC of the nonempty DECISION, not a false binary HAR accuracy.",
                   "40-minute full /180-second quick budgets include preparation and reporting, with cooperative checks and output margin. "
                   "A timeout produces measured partial results; runtime compliance still requires measurement on this PC.",
                   "Latency uses200 batch-one timings from the first fit of each architecture/representation/class count, "
                   "explicitly reused across later fits; RSS remains per-training-process sampled by original fit()."],
               "software": {"numpy": np.__version__, "torch": torch.__version__}, "results": [], "pooled": []}
    rows, timing_cache = [], {}
    records = owners = None
    report_dir = run / "report" if args.quick else ROOT / "reports/wifi-har-benchmark-20261019"
    try:
        torch.set_num_threads(8)
        summary["git_head"] = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
        summary["git_branch"] = subprocess.check_output(["git", "branch", "--show-current"], text=True).strip()
        sources = [*sorted((ROOT / "training/wifi_har").glob("*.py")), ROOT / "scripts/export-wifi-engine-windows.ts",
                   ROOT / "scripts/score-wifi-monitor.ts", ROOT / "scripts/emulate-csi-reports.py", ROOT / "tests/test_wifi_har.py"]
        summary["source_hashes"] = {str(p.relative_to(ROOT)): sha256(p) for p in sources}
        records, summary["inventory"] = inventory(args.data_root)
        print(json.dumps(summary["inventory"]["counts"]), flush=True)
        arrays, owners, starts, hashes, coverage = load_windows(records, ROOT / "runs/wifi-har/cache")
        summary["data_hashes"], summary["primary_window_coverage"] = hashes, coverage
        primary = PrimaryStore(primary_dir, records, owners, starts, hashes)
        if not args.quick:
            primary.require_complete()
            primary_summary = report_dir / "summary.json"
            if primary_summary.exists():
                current = json.loads(primary_summary.read_text(encoding="utf-8"))
                if current.get("run_id") == args.primary_run_id and current.get("status") == "RUNNING":
                    raise ValueError("primary report is still RUNNING; wait for primary process to exit before full R2")
        artifact_paths = sorted(primary_dir.glob("*-3-A-*-completed.json")) + sorted(primary_dir.glob("*-3-A-*-predictions.npz")) + sorted(primary_dir.glob("*-engine-states.json"))
        summary["primary_artifact_hashes"] = {p.name: sha256(p) for p in artifact_paths}
        metadata = {k: summary[k] for k in ("experiment", "config", "primary_run", "source_hashes", "primary_artifact_hashes", "data_hashes", "git_head")}
        metadata_path = run / "r2-metadata.json"
        if metadata_path.exists():
            if not args.resume:
                raise ValueError("R2 run-id already exists: use --resume or a new run-id")
            if json.loads(metadata_path.read_text(encoding="utf-8")) != metadata:
                raise ValueError("R2 resume data/code/primary-artifact/config mismatch")
        else:
            atomic_json(metadata_path, metadata)
        folds = build_folds(records)
        for task in task_stream(args.experiment, args.quick, records, folds, arrays, owners, starts, args.data_root,
                                run, primary, summary):
            run_task(task, records, owners, primary, run, config, args.quick, args.resume, deadline, summary, rows, timing_cache)
        summary["status"] = "SMOKE COMPLETED; NOT BENCHMARK EVIDENCE" if args.quick else "COMPLETED; CONFOUNDED; REVIEW PENDING"
        if summary["skipped"]:
            summary["status"] += "; UNSUPPORTED ARMS LISTED"
        if not args.quick:
            summary["primary_readme_annotation"] = annotate_primary_readme(report_dir, args.primary_run_id)
    except Exception as error:
        summary["status"] = "INCOMPLETE; REVIEW PENDING"
        summary["errors"].append(f"{type(error).__name__}: {error}")
        import traceback
        traceback.print_exc()
    finally:
        summary["wall_seconds"] = time.monotonic() - started
        summary["results"] = clean(rows)
        if rows:
            try:
                summary["pooled"] = pool(rows, records, owners)
            except Exception as error:
                summary["status"] = "INCOMPLETE; AGGREGATION ERROR; REVIEW PENDING"
                summary["errors"].append(f"{type(error).__name__}: {error}")
        write_experiments(report_dir, summary)
        print(f"R2 status: {summary['status']}; measured fits={len(rows)}; wall_seconds={time.monotonic() - started:.2f}", flush=True)
        print(f"R2 result files: {report_dir / 'experiments.json'} ; {report_dir / 'EXPERIMENTS.md'}", flush=True)
    return 1 if summary["errors"] else 0


if __name__ == "__main__":
    raise SystemExit(main())

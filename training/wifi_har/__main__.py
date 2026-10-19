"""python -m training.wifi_har --quick / --resume; no dependency installation."""
from __future__ import annotations

import argparse
import json
import subprocess
import time
from pathlib import Path

import numpy as np
import torch

from .data import ROOT, duplicate_audit, inventory, load_windows, read_reports, sha256, window_hashes
from .metrics import breakdown
from .models import MODELS, NEURAL, Classifier
from .report import aggregate, clean, write_report
from .splits import build_folds
from .train import fit, latency, logits

LIMITATIONS = [
    "Public-data only; receiver/chip/room confounding and only three BUET subjects. No labelled owner's-site validation.",
    "BUET empty allocation: S01 gets empty_01/04/07; S02 gets 02/05/08; S03 gets 03/06/09. Both receivers stay together. "
    "Validation holds the next subject and its empty group out; only the remaining subject trains in LOSO.",
    "ESPectre has three included environments, sufficient for leave-one-environment-out with the next sorted environment for validation. "
    "Publisher exclude flags are respected; publisher train/selection/holdout roles are replaced by the documented grouped research split.",
    "Cross-dataset validation uses BUET S03 plus empty group 3, or the last sorted ESPectre environment, from the source only.",
    "Heuristic reuses production engine, parser, calibration selection order and fresh restored baseline per recording. "
    "Where no training empty exists in the target receiver/room, reserve one target empty recording (both RX for a BUET session) "
    "for calibration adaptation; remove it from ALL scored models. This gives the heuristic privileged empty-room information. "
    "No reference or normalization statistics for learned models use calibration, validation or test sessions.",
    "Heuristic unavailable receivers are explicitly counted; compare learned models on heuristic-matched windows as well as all windows. "
    "A reference-relative variant is skipped: held-out rooms/datasets have no matching training empty reference.",
    "Per-window scalar amplitude centering/scaling preserves subcarrier shape. A has eight log1p firmware power bins, "
    "jitter, jitterSlow (missing=0), and one slow-jitter availability mask (11 channels). B has 32 log1p amplitude bands, "
    "20 Hz device-clock interpolation, no difference channels. No session statistics. B uses full captured frame rate before resampling.",
    "Identical A/B start times: 10 s windows, 2.5 s stride; first 5 s excluded for heuristic warmup. "
    "A alternates 12/13-report advances to realize 2.5 s at 5 Hz. Gaps >400 ms in A or >250 ms in raw B reject the paired window.",
    "Overlapping windows are dependent. False presences/hour is false WINDOW DECISIONS divided by empty windows × 2.5 s / 3600, "
    "not independent alert episodes/hour. Coverage excludes calibration, warmup, short recordings and rejected gaps.",
    "Reserving the only empty session for each receiver can leave a held-out room with no scored empty class. "
    "Class support and missing classes are reported; undefined empty FP is null. Macro-F1 uses all requested classes, "
    "including zero for absent classes; such a fold cannot validate three-class recognition even if occupied labels score well.",
    "Fixed width-16 networks: two-convolution CNN; three residual TCN blocks at dilations 1/2/4; "
    "one-layer width-16 two-head Transformer (FFN32); two convolutions plus that encoder. B is pooled 4× before neural encoders. "
    "Small configs bound CPU cost; undertraining cannot establish an information-theoretic hardware limit.",
    "AdamW, class weights from training windows only, epoch warmup/cosine LR, patience-based validation macro-F1 stopping, "
    "train-only gain/noise/circular shift. Epoch training subsets are uniform without replacement and resampled each epoch. "
    "No test hyperparameter search; neural seeds 17/29/43, logistic seed17. Best A export uses validation score only.",
    "Four-class empty/sit/stand/walk is NOT VALIDATED: sit has only one session per subject.",
    "CPU latency excludes disk loading/normalization for neural models; logistic includes handcrafted statistics. "
    "200 batch-one measurements after 20 warmups; repetitions allowed when <200 unique windows. "
    "Heuristic latency sums per-report engine ingest costs over each 50-report window, with state accumulated from the session start.",
]


def engine_predictions(records, fold, owners, starts, indices, run):
    manifest = []
    def reports_path(record):
        if record.reports.exists():
            return str(record.reports)
        target = run / f"emulated-{sha256(record.path)}.log"
        if not target.exists():
            target.write_text("".join(json.dumps(r) + "\n" for r in read_reports(record)), encoding="utf-8")
        return str(target)
    for owner in sorted(set(owners[indices].tolist())):
        record = records[owner]
        calibration = fold.calibration.get(record.board_room)
        if calibration is not None:
            manifest.append({"id": record.id, "reports": reports_path(record), "calibration": reports_path(records[calibration])})
    source = run / f"{fold.name}-engine-manifest.json"
    output = run / f"{fold.name}-engine-states.json"
    source.write_text(json.dumps(manifest), encoding="utf-8")
    result = subprocess.run(["node", "--experimental-strip-types", str(ROOT / "scripts/export-wifi-engine-windows.ts"),
                             str(source), str(output)], capture_output=True, text=True, check=False)
    if result.returncode:
        raise RuntimeError(f"engine exporter exit {result.returncode}: {result.stderr.strip()}")
    states = json.loads(output.read_text())
    predictions = np.full(len(indices), -1, dtype=int)
    duration = []
    errors = []
    for j, wi in enumerate(indices):
        entry = states.get(records[owners[wi]].id, {})
        if "error" in entry:
            errors.append(entry["error"])
        selected = [r for r in entry.get("states", []) if starts[wi] <= r["timeMs"] < starts[wi] + 10000 and r["usable"]]
        if len(selected) == 50:
            # Fixed tie rule: lowest class id (empty, then static, then motion).
            predictions[j] = int(np.bincount([r["prediction"] for r in selected], minlength=3).argmax())
            duration.append(sum(r["elapsedMs"] for r in selected))
    timing = {"median_ms": float(np.median(duration)), "p95_ms": float(np.percentile(duration, 95)),
              "measurements": len(duration), "batch_size": 1,
              "meets_200_window_requirement": len(duration) >= 200,
              "method": "sum of 50 sequential per-report engine ingest times; overlaps reuse timings"} if duration else None
    return predictions, {"latency": timing, "supported_windows": int((predictions >= 0).sum()),
                         "total_test_windows": len(indices), "errors": sorted(set(errors)),
                         "parameters": 0, "peak_process_rss_bytes": max((r.get("peakProcessRssBytes", 0) for r in states.values()), default=0)}


def export_best(best, run, arrays, owners, folds, records):
    import onnxruntime as ort
    row = best
    model = Classifier(row["model"], 11, 3, 5)
    model.load_state_dict(torch.load(run / row["checkpoint"], weights_only=False, map_location="cpu")["best"])
    model.eval()
    fold = next(f for f in folds if f.name == row["fold"])
    indices = np.flatnonzero(np.isin(owners, fold.val))[:200]
    x = torch.from_numpy(arrays["A"][indices])
    path = run / "best-uplink.onnx"
    # Legacy exporter avoids onnxscript dependency; disable attention fastpath for portable operators.
    torch.backends.mha.set_fastpath_enabled(False)
    torch.onnx.export(model, x[:1], str(path), input_names=["window"], output_names=["logits"],
                      dynamic_axes={"window": {0: "batch"}, "logits": {0: "batch"}}, opset_version=17, dynamo=False)
    session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    reference = logits(model, x)
    actual = session.run(None, {"window": x.numpy()})[0]
    diff = float(np.max(np.abs(reference - actual)))
    if diff > 1e-4:
        raise ValueError(f"ONNX parity max abs logit diff {diff} exceeds 1e-4")
    return {"checkpoint": row["checkpoint"], "selection": "highest validation macro-F1 among primary A neural fits; no test scores",
            "path": str(path.relative_to(ROOT)), "validation_windows": len(x), "max_abs_logit_diff": diff, "tolerance": 1e-4}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=Path("C:/Users/DP-IT/Downloads/du-an-data/wifi-csi"))
    parser.add_argument("--run-id", default="full-20261019")
    parser.add_argument("--quick", action="store_true")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--epochs", type=int, default=6)
    parser.add_argument("--seeds", type=int, nargs="+", default=[17, 29, 43])
    args = parser.parse_args(argv)
    if not args.run_id or any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_" for c in args.run_id):
        parser.error("run-id must be a simple filename")
    if args.epochs < 1:
        parser.error("epochs must be positive")
    started = time.monotonic()
    deadline = started + (180 if args.quick else 2700)
    run = ROOT / "runs/wifi-har" / ("quick-" + args.run_id if args.quick else args.run_id)
    run.mkdir(parents=True, exist_ok=True)
    report_dir = run / "report" if args.quick else ROOT / "reports/wifi-har-benchmark-20261019"
    config = {"epochs": 1 if args.quick else args.epochs, "logistic_epochs": 1 if args.quick else 20,
              "patience": 2, "batch_size": 128, "epoch_windows": 128 if args.quick else 1536, "lr": 0.003,
              "neural_seeds": args.seeds[:1] if args.quick else args.seeds, "threads": 8,
              "window_seconds": 10, "stride_seconds": 2.5, "B_material_gain": 0.05}
    summary = {"task": "WIFI-V3-T1", "status": "RUNNING", "quick": args.quick, "config": config,
               "git_head": subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip(),
               "git_branch": subprocess.check_output(["git", "branch", "--show-current"], text=True).strip(),
               "limitations": LIMITATIONS, "errors": [], "results": [], "aggregates": [], "run_id": args.run_id,
               "software": {"numpy": np.__version__, "torch": torch.__version__}, "duplicate_audits": []}
    sources = [*sorted((ROOT / "training/wifi_har").glob("*.py")), ROOT / "scripts/emulate-csi-reports.py",
               ROOT / "scripts/export-wifi-engine-windows.ts", ROOT / "scripts/score-wifi-csi-sessions.ts",
               ROOT / "app/wifi-sensing-engine.ts", ROOT / "app/wifi-sensing-protocol.ts"]
    summary["source_hashes"] = {str(p.relative_to(ROOT)): sha256(p) for p in sources}
    results = []
    best = None
    try:
        torch.set_num_threads(8)
        records, summary["inventory"] = inventory(args.data_root)
        print(json.dumps(summary["inventory"]["counts"], indent=1), flush=True)
        folds = build_folds(records)
        summary["splits"] = [{"name": f.name, **{k: [records[i].id for i in getattr(f, k)] for k in ("train", "val", "test", "calibration_reserved")},
                              "calibration": {k: records[i].id for k, i in f.calibration.items()}} for f in folds]
        arrays, owners, starts, summary["data_hashes"], summary["window_coverage"] = load_windows(records, ROOT / "runs/wifi-har/cache")
        metadata = {"config": config, "git_head": summary["git_head"], "source_hashes": summary["source_hashes"], "data_hashes": summary["data_hashes"],
                    "splits": summary["splits"]}
        metadata_path = run / "run-metadata.json"
        if metadata_path.exists():
            if not args.resume:
                raise ValueError("run-id already exists; choose a new run-id or --resume")
            if json.loads(metadata_path.read_text()) != metadata:
                raise ValueError("resume run data/configuration/splits mismatch")
        else:
            metadata_path.write_text(json.dumps(metadata), encoding="utf-8")
        hashes = {k: window_hashes(x) for k, x in arrays.items()}
        summary["window_counts"] = {k: len(x) for k, x in arrays.items()}
        if args.quick:
            folds = folds[:1]
        for fold in folds:
            parts = {k: np.flatnonzero(np.isin(owners, getattr(fold, k))) for k in ("train", "val", "test")}
            if any(not len(v) for v in parts.values()):
                raise ValueError(f"empty window partition: {fold.name}")
            for rep in arrays:
                duplicate = duplicate_audit(hashes[rep], parts)
                summary["duplicate_audits"].append({"fold": fold.name, "representation": rep, "identical_across_splits": duplicate})
                if duplicate:
                    raise ValueError(f"identical windows across splits: {fold.name}/{rep}, n={len(duplicate)}; scoring refused")
            test = parts["test"]
            engine = np.full(len(test), -1)
            try:
                engine, engine_meta = engine_predictions(records, fold, owners, starts, test, run)
                for rep in arrays:
                    mask = engine >= 0
                    yy = np.asarray([records[i].label for i in owners[test[mask]]])
                    results.append({"fold": fold.name, "representation": rep, "model": "heuristic", "classes": 3, "seed": 0,
                                    "metrics": breakdown(yy, engine[mask], owners[test[mask]], records, 3), **engine_meta,
                                    "_y": yy, "_pred": engine[mask], "_owners": owners[test[mask]], "_matched": np.ones(mask.sum(), bool)})
            except (OSError, RuntimeError) as e:
                summary["errors"].append(f"{fold.name}: {e}")
            for classes in ([3, 4] if fold.name.startswith("buet_loso") else [3]):
                for rep, values in arrays.items():
                    x = {k: torch.from_numpy(values[v]) for k, v in parts.items()}
                    labels = np.asarray([r.label if classes == 3 else r.label4 for r in records])[owners]
                    y = {k: torch.from_numpy(labels[v]).long() for k, v in parts.items()}
                    for kind in MODELS:
                        seeds = [17] if kind == "logistic" else config["neural_seeds"]
                        for seed in seeds:
                            if time.monotonic() >= deadline:
                                raise TimeoutError("benchmark wall budget exhausted; partial report retained")
                            key = f"{fold.name}-{classes}-{rep}-{kind}-{seed}"
                            completed = run / f"{key}-completed.json"
                            if args.resume and completed.exists():
                                row = json.loads(completed.read_text())
                                with np.load(run / f"{key}-predictions.npz", allow_pickle=False) as saved:
                                    if not np.array_equal(saved["indices"], test):
                                        raise ValueError("resume test window identity mismatch")
                                    row.update(_y=y["test"].numpy(), _pred=saved["prediction"], _owners=owners[test], _matched=engine >= 0)
                                results.append(row)
                                if rep == "A" and classes == 3 and kind in NEURAL and (best is None or row["validation_macro_f1"] > best["validation_macro_f1"]):
                                    best = row
                                continue
                            print(f"fit {key}", flush=True)
                            model, meta = fit(kind, x["train"], y["train"], x["val"], y["val"], classes,
                                              5 if rep == "A" else 20, seed, config, run / f"{key}.pt",
                                              run / "log.jsonl", args.resume, deadline)
                            pred = logits(model, x["test"]).argmax(1)
                            row = {"fold": fold.name, "representation": rep, "model": kind, "classes": classes,
                                   "seed": seed, "checkpoint": f"{key}.pt", **meta, "latency": latency(model, x["test"]),
                                   "metrics": breakdown(y["test"].numpy(), pred, owners[test], records, classes),
                                   "heuristic_matched_metrics": breakdown(y["test"].numpy()[engine >= 0], pred[engine >= 0], owners[test][engine >= 0], records, classes),
                                   "_y": y["test"].numpy(), "_pred": pred, "_owners": owners[test], "_matched": engine >= 0}
                            results.append(row)
                            np.savez(run / f"{key}-predictions.npz", indices=test, prediction=pred)
                            completed.write_text(json.dumps(clean(row)), encoding="utf-8")
                            with (run / "log.jsonl").open("a", encoding="utf-8") as f:
                                f.write(json.dumps({"event": "evaluated", **clean(row)}) + "\n")
                            if rep == "A" and classes == 3 and kind in NEURAL and (best is None or row["validation_macro_f1"] > best["validation_macro_f1"]):
                                best = row
                            summary["results"] = clean(results)
                            summary["aggregates"] = aggregate(results, records)
                            write_report(report_dir, summary)
        summary["status"] = "SMOKE COMPLETED" if args.quick else "COMPLETED; REVIEW PENDING"
        if best:
            try:
                summary["onnx"] = export_best(best, run, arrays, owners, folds, records)
            except Exception as e:
                summary["errors"].append(f"ONNX export/parity: {type(e).__name__}: {e}")
        if summary["errors"]:
            summary["status"] = "PARTIAL; ERRORS REQUIRE REVIEW"
    except Exception as e:
        summary["status"] = "INCOMPLETE"
        summary["errors"].append(f"{type(e).__name__}: {e}")
        import traceback
        traceback.print_exc()
    finally:
        summary["wall_seconds"] = time.monotonic() - started
        summary["results"] = clean(results)
        if results:
            summary["aggregates"] = aggregate(results, records)
        write_report(report_dir, summary)
    return 0 if not summary["errors"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

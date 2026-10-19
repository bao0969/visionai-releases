"""Round-two adapters; frozen primary code and primary run artifacts are read-only."""
from contextlib import contextmanager
import json
import subprocess
from unittest.mock import patch

import numpy as np

from . import train as training
from .controls import binary_auc
from .data import ROOT, read_reports
from .metrics import breakdown
from .models import augment


def experiment_augment(x, training_batch, representation):
    if not training_batch:
        return x
    if representation == "A50m":
        result = augment(x, True, 8)
        result[:, :, :11] *= result[:, :, 11:12]
        return result
    if representation in ("A-ref", "B-ref"):
        width, amplitude = (11, 8) if representation == "A-ref" else (32, 32)
        # The appended residual identifies the FIXED calibration shape.
        reference = x[:, :1, :amplitude] - x[:, :1, width:]
        plain = augment(x[:, :, :width], True, amplitude)
        import torch
        return torch.cat([plain, plain[:, :, :amplitude] - reference], dim=2)
    return augment(x, True, 32 if representation == "B" else 8)


@contextmanager
def fit_augmentation(representation):
    """Process-local hook into the unchanged fit(); restored even on failure.

    Runs are sequential in this process. The primary benchmark runs in another
    process, so neither its source nor its globals are modified. Optimizer,
    architecture, validation, checkpointing and scheduling remain fit()'s.
    """
    def transform(x, training_batch, amplitude_channels):
        return experiment_augment(x, training_batch, representation)
    with patch.object(training, "augment", transform):
        yield


def measured(y, pred, owners, records, classes, score=None, stride_seconds=2.5):
    result = breakdown(y, pred, owners, records, classes)
    result["overall"]["auc"] = binary_auc(y, score) if classes == 2 and score is not None else None
    if classes == 2:
        result["label_semantics"] = "negative-control capture block/date; NOT empty/static labels"
        for row in [result["overall"], *result["sessions"].values(), *[result[k] for k in ("RX1", "RX2") if k in result]]:
            row["control_class0_false_positive_rate"] = row["empty_false_presence_rate"]
            for key in ("empty_false_presence_rate", "static_recall", "empty_stride_hours", "empty_windows",
                        "false_presence_windows", "false_presence_window_decisions_per_hour"):
                row[key] = None
    else:
        result["confound_status"] = "CONFOUNDED: presence labels co-vary with capture time/session"
        for row in [result["overall"], *result["sessions"].values(), *[result[k] for k in ("RX1", "RX2") if k in result]]:
            row["empty_stride_hours"] = row["empty_windows"] * stride_seconds / 3600
            row["false_presence_window_decisions_per_hour"] = (row["false_presence_windows"] / row["empty_stride_hours"]
                                                               if row["empty_windows"] else None)
    result["stride_seconds"] = stride_seconds
    return result


class PrimaryStore:
    """Load saved primary decisions, never re-evaluate a primary learned model."""
    def __init__(self, run, records, owners, starts, hashes):
        self.run, self.records, self.owners, self.starts = run, records, owners, starts
        metadata_path = run / "run-metadata.json"
        self.metadata = json.loads(metadata_path.read_text(encoding="utf-8")) if metadata_path.exists() else None
        if self.metadata is None:
            raise ValueError(f"primary run metadata unavailable: {metadata_path}")
        if self.metadata["data_hashes"] != hashes:
            raise ValueError("primary data/report hashes differ from experiment data")
        from .data import sha256
        for name, digest in self.metadata["source_hashes"].items():
            if sha256(ROOT / name) != digest:
                raise ValueError(f"frozen primary source differs: {name}")
        self.splits = {f["name"]: f for f in self.metadata["splits"]}
        self.cache, self.state_cache = {}, {}

    def require_complete(self):
        missing = []
        for fold in self.splits:
            for kind in ("logistic", "cnn", "tcn", "transformer", "cnn_transformer"):
                seeds = [17] if kind == "logistic" else self.metadata["config"]["neural_seeds"]
                for seed in seeds:
                    if not (self.run / f"{fold}-3-A-{kind}-{seed}-completed.json").exists():
                        missing.append(f"{fold}/{kind}/{seed}")
        if missing:
            raise ValueError(f"primary A benchmark is still running/incomplete ({len(missing)} fits); run full R2 AFTER primary completes")

    def predictions(self, fold, kind, seed, indices, representation="A"):
        key = (fold, kind, seed, representation)
        if key not in self.cache:
            name = f"{fold}-3-{representation}-{kind}-{seed}"
            completed = self.run / f"{name}-completed.json"
            mapping = {}
            if completed.exists():
                with np.load(self.run / f"{name}-predictions.npz", allow_pickle=False) as saved:
                    for wi, pred in zip(saved["indices"], saved["prediction"], strict=True):
                        record = self.records[self.owners[wi]]
                        if record.id not in self.splits[fold]["test"]:
                            raise ValueError("primary comparison includes a non-test recording")
                        mapping[int(wi)] = int(pred)
            self.cache[key] = mapping
        return np.asarray([self.cache[key].get(int(i), -1) for i in indices], int)

    def oof(self, kind, seed, indices):
        output = np.full(len(indices), -1, int)
        for fold, split in self.splits.items():
            if not fold.startswith(("buet_loso_", "espectre_loeo_")):
                continue
            selected = np.asarray([self.records[self.owners[i]].id in split["test"] for i in indices])
            if selected.any():
                output[selected] = self.predictions(fold, kind, seed, indices[selected])
        return output

    def engine_states(self, fold):
        if fold not in self.state_cache:
            path = self.run / f"{fold}-engine-states.json"
            self.state_cache[fold] = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
        return self.state_cache[fold]

    def heuristic(self, fold, indices, states=None, slots=None):
        output = np.full(len(indices), -1, int)
        states = self.engine_states(fold) if states is None else states
        for j, wi in enumerate(indices):
            entry = states.get(self.records[self.owners[wi]].id, {})
            selected = [r for r in entry.get("states", []) if self.starts[wi] <= r["timeMs"] < self.starts[wi] + 10000 and r["usable"]]
            if slots is None:
                if len(selected) != 50:
                    continue
            elif len(selected) != 25:
                continue
            output[j] = int(np.bincount([r["prediction"] for r in selected], minlength=3).argmax())
        return output

    def heuristic_oof(self, indices):
        output = np.full(len(indices), -1, int)
        for fold, split in self.splits.items():
            if not fold.startswith(("buet_loso_", "espectre_loeo_")):
                continue
            selected = np.asarray([self.records[self.owners[i]].id in split["test"] for i in indices])
            if selected.any():
                output[selected] = self.heuristic(fold, indices[selected])
        return output


def lossy_engine_states(records, fold, delivered, run):
    """Feed only delivered CSI to the unchanged exporter; calibration held fixed."""
    manifest = []
    for owner in fold.test:
        record = records[owner]
        calibration = fold.calibration.get(record.board_room)
        if calibration is None:
            continue
        path = run / f"lossy-{owner}.log"
        if not path.exists():
            reports = read_reports(record)
            path.write_text("".join(json.dumps(reports[i]) + "\n" for i in delivered[owner]), encoding="utf-8")
        calibration_path = records[calibration].reports
        if not calibration_path.exists():
            calibration_path = run / f"calibration-{calibration}.log"
            if not calibration_path.exists():
                calibration_path.write_text("".join(json.dumps(r) + "\n" for r in read_reports(records[calibration])), encoding="utf-8")
        manifest.append({"id": record.id, "reports": str(path), "calibration": str(calibration_path)})
    source, output = run / f"{fold.name}-lossy-manifest.json", run / f"{fold.name}-lossy-states.json"
    if output.exists():
        return json.loads(output.read_text(encoding="utf-8"))
    source.write_text(json.dumps(manifest), encoding="utf-8")
    result = subprocess.run(["node", "--experimental-strip-types", str(ROOT / "scripts/export-wifi-engine-windows.ts"),
                             str(source), str(output)], capture_output=True, text=True, check=False)
    if result.returncode:
        raise RuntimeError(f"lossy heuristic exporter exit {result.returncode}: {result.stderr}")
    return json.loads(output.read_text(encoding="utf-8"))

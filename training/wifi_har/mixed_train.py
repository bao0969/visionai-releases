"""Train public-label Wi-Fi models with a controlled native-CSI pretraining ablation."""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import json
import os
from pathlib import Path

import numpy as np
import torch
from torch import nn

from .capture_filter import write_json
from .mixed_data import BINS, FRAMES, OCCUPIED, STILL, sha256

SEEDS = (17, 41)
SSL_STEPS = 280
EPOCHS = 22
STEPS_PER_EPOCH = 18
BATCH = 48
VARIANTS = ("scratch", "public_ssl", "mixed_ssl", "statistics", "gain_control")
CLASSES = ("empty", "still", "moving")


def now():
    return datetime.now(timezone.utc).isoformat()


def log(value):
    print(json.dumps(value, allow_nan=False), flush=True)


class Net(nn.Module):
    def __init__(self, mode):
        super().__init__()
        self.mode = mode
        if mode in ("statistics", "gain_control"):
            width = 3 * BINS if mode == "statistics" else 2
            self.head = nn.Sequential(nn.Linear(width, 24), nn.GELU(), nn.Linear(24, 3))
        else:
            self.encoder = nn.Sequential(
                nn.Conv1d(BINS + 1, 32, 5, padding=2), nn.GELU(),
                nn.Conv1d(32, 32, 5, padding=4, dilation=2), nn.GELU(),
                nn.Conv1d(32, 32, 3, padding=4, dilation=4), nn.GELU())
            self.decoder = nn.Conv1d(32, BINS, 1)
            self.head = nn.Sequential(nn.Linear(64 + BINS, 32), nn.GELU(), nn.Linear(32, 3))

    def encode(self, x, mask):
        visible = x.masked_fill(mask.unsqueeze(-1), 0)
        return self.encoder(torch.cat((visible, mask.unsqueeze(-1)), -1).transpose(1, 2))

    def forward(self, x, level):
        if self.mode == "gain_control":
            level = level / 5
            return self.head(torch.stack((level, level.square()), 1))
        delta = x.diff(dim=1).abs().mean(1)
        if self.mode == "statistics":
            return self.head(torch.cat((x.mean(1), x.std(1), delta), 1))
        mask = torch.zeros(x.shape[:2], dtype=torch.bool, device=x.device)
        z = self.encode(x, mask)
        return self.head(torch.cat((z.mean(2), z.std(2), delta), 1))


def mask_span(x, rng):
    """Hold out one interior span per window; keep calibration and anchors visible."""
    lengths = torch.from_numpy(rng.integers(4, 10, size=len(x)))
    starts = torch.from_numpy(rng.integers(5, FRAMES - lengths.numpy()))
    ends = starts + lengths
    time = torch.arange(FRAMES)[None, :]
    mask = (time >= starts[:, None]) & (time < ends[:, None])
    rows = torch.arange(len(x))
    alpha = ((time - starts[:, None] + 1) / (lengths[:, None] + 1)).clamp(0, 1)
    left, right = x[rows, starts - 1], x[rows, ends]
    baseline = torch.lerp(left[:, None], right[:, None], alpha.unsqueeze(-1))
    return mask, baseline


def partial_loss(logits, truth):
    """Binary occupied truth allows both occupied outputs, never invents activity."""
    if bool(((truth < 0) | (truth > OCCUPIED)).any()):
        raise ValueError("supervised batch contains non-activity or unknown truth")
    lp = logits.log_softmax(dim=-1)
    direct = lp.gather(1, truth.clamp(max=2).unsqueeze(-1)).squeeze(-1)
    binary = torch.logsumexp(lp[:, 1:], dim=1)
    return -torch.where(truth == OCCUPIED, binary, direct).mean()


def weights(data, indices, supervised=True):
    groups = [(str(data["source"][i]), int(data["y"][i]) if supervised else -1,
               str(data["group"][i])) for i in indices]
    windows = Counter(groups)
    recordings = Counter(key[:2] for key in windows)
    labels = Counter(source for source, _ in recordings)
    w = np.asarray([1 / (windows[key] * recordings[key[:2]] * labels[key[0]]) for key in groups])
    return w / w.sum()


def pretrain(model, x, data, train, site, variant, rng):
    """Keep total optimization and the public sampling policy fixed across ablations."""
    p = weights(data, train, supervised=False)
    opt = torch.optim.AdamW(model.parameters(), lr=.0015)
    seen_site = set()
    for _ in range(SSL_STEPS):
        if variant == "mixed_ssl":
            board = rng.choice(site, size=BATCH // 2)
            seen_site.update(board.tolist())
            idx = np.r_[rng.choice(train, size=BATCH // 2, p=p), board]
        else:
            idx = rng.choice(train, size=BATCH, p=p)
        batch = x[idx]
        mask, baseline = mask_span(batch, rng)
        pred = baseline + model.decoder(model.encode(batch, mask)).transpose(1, 2)
        loss = (pred[mask] - batch[mask]).square().mean()
        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()
    return len(seen_site)


def classification_metrics(y, probabilities):
    if not len(y):
        return None
    fine = y != OCCUPIED
    pred = probabilities.argmax(1)
    # Presence is the sum of both occupied probabilities, not the top class.
    occupied = probabilities[:, 1:].sum(1) >= .5
    matrix = np.zeros((3, 3), np.int64)
    np.add.at(matrix, (y[fine], pred[fine]), 1)

    def macro_f1(m):
        denom = m.sum(1) + m.sum(0)
        return float(np.mean(2 * np.diag(m)[denom > 0] / denom[denom > 0])) if denom.any() else None

    binary = np.zeros((2, 2), np.int64)
    np.add.at(binary, ((y != 0).astype(int), occupied.astype(int)), 1)
    return {"n": len(y), "confusion_3": matrix.tolist(), "occupancy_confusion": binary.tolist(),
            "macro_f1_3": macro_f1(matrix), "occupancy_macro_f1": macro_f1(binary),
            "empty_false_presence": float(occupied[y == 0].mean()) if (y == 0).any() else None,
            "still_recall": float((pred[y == STILL] == STILL).mean()) if (y == STILL).any() else None,
            "motion_recall": float((pred[y == 2] == 2).mean()) if (y == 2).any() else None}


@torch.no_grad()
def predict(model, x, level, idx):
    model.eval()
    return torch.cat([model(x[part], level[part]).softmax(-1)
                      for part in np.array_split(idx, max(1, (len(idx) + 127) // 128))]).numpy()


def score_sources(data, idx, probabilities):
    score = {}
    for source in np.unique(data["source"][idx]):
        keep = data["source"][idx] == source
        y = data["y"][idx][keep]
        p = probabilities[keep]
        m = classification_metrics(y, p)
        group = data["group"][idx][keep]
        units = sorted(set(zip(group, y, strict=True)))
        m["recordings"] = len(set(group))
        m["recording_macro"] = classification_metrics(
            np.asarray([label for _, label in units]),
            np.stack([p[(group == name) & (y == label)].mean(0) for name, label in units]))
        after = (data["age"][idx][keep] >= 130) & (y == STILL)
        m["still_after_130s"] = {
            "windows": int(after.sum()),
            "recordings": len(set(group[after])),
            "occupied_recall": float((p[after, 1:].sum(1) >= .5).mean()) if after.any() else None,
            "still_recall": float((p[after].argmax(1) == STILL).mean()) if after.any() else None}
        score[str(source)] = m
    return score


def validation_score(results):
    scores = []
    for source, metric in results.items():
        report = metric["recording_macro"]
        scores.append(report["occupancy_macro_f1"] if source == "home" else report["macro_f1_3"])
    return float(np.mean(scores))


def fit(data, x, level, train, val, site, variant, seed, root):
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    model = Net(variant)
    count = 0
    name = f"{variant}-{seed}"
    if variant.endswith("_ssl"):
        count = pretrain(model, x, data, train, site, variant, rng)
        torch.save(model.state_dict(), root / f"{name}-pretrain.pt")
    # Start supervised sampling from the same seed in every model variant.
    rng = np.random.default_rng(seed + 100)
    opt = torch.optim.AdamW(model.parameters(), lr=.002)
    p = weights(data, train)
    best, best_value, best_epoch = None, -1, -1
    truth = torch.from_numpy(data["y"].astype(np.int64))
    for epoch in range(1, EPOCHS + 1):
        model.train()
        for _ in range(STEPS_PER_EPOCH):
            idx = rng.choice(train, size=BATCH, p=p)
            loss = partial_loss(model(x[idx], level[idx]), truth[idx])
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
        validation = score_sources(data, val, predict(model, x, level, val))
        value = validation_score(validation)
        if value > best_value:
            best_value, best_epoch, best = value, epoch, validation
            torch.save(model.state_dict(), root / f"{name}.pt")
    result = {"name": name, "variant": variant, "seed": seed, "epoch": best_epoch,
              "validation_score": best_value, "validation": best, "native_pretrain_unique": count,
              "checkpoint_sha256": sha256(root / f"{name}.pt")}
    if variant.endswith("_ssl"):
        result["pretrain_sha256"] = sha256(root / f"{name}-pretrain.pt")
    log({k: v for k, v in result.items() if k != "validation"})
    return result


def load_corpus(root):
    intake = json.loads((root / "intake.json").read_text(encoding="utf-8"))
    path = root / "corpus.npz"
    if sha256(path) != intake["corpus_sha256"]:
        raise ValueError("corpus checksum mismatch")
    with np.load(path, allow_pickle=False) as pack:
        data = {k: pack[k] for k in pack.files}
    if (data["x"].shape != (len(data["y"]), FRAMES, BINS) or not np.isfinite(data["x"]).all() or
            not np.array_equal(data["source"] == "site", data["y"] < 0)):
        raise ValueError("corpus shape, data or truth partition mismatch")
    return data, torch.from_numpy(data["x"]), torch.from_numpy(data["level"])


def train_run(root):
    if (root / "selection.json").exists():
        raise ValueError("run is already frozen")
    data, x, level = load_corpus(root)
    train, val, site = [np.flatnonzero(data["split"] == split) for split in ("train", "validation", "site_train")]
    if (not len(site) or set(data["y"][train]) != {0, 1, 2, 3} or
            set(data["source"][val]) != {"home", "espectre"} or
            set(data["y"][val][data["source"][val] == "espectre"]) != {0, 1, 2}):
        raise ValueError("insufficient labelled development partitions or native input")
    results = [fit(data, x, level, train, val, site, variant, seed, root)
               for variant in VARIANTS
               for seed in (SEEDS[:1] if variant in ("statistics", "gain_control") else SEEDS)]
    means = {v: float(np.mean([m["validation_score"] for m in results if m["variant"] == v]))
             for v in VARIANTS}
    method = max((v for v in VARIANTS if v != "gain_control"), key=means.get)
    selected = max((m for m in results if m["variant"] == method), key=lambda m: m["validation_score"])
    write_json(root / "selection.json", {"frozen_utc": now(), "code_sha256": sha256(Path(__file__)),
               "corpus_sha256": sha256(root / "corpus.npz"), "selected": selected["name"],
               "selection_rule": "best variant mean validation score across seeds, then best seed",
               "variant_means": means, "models": results,
               "train_windows": len(train), "validation_windows": len(val), "site_train_windows": len(site),
               "protocol": {"seeds": SEEDS, "ssl_steps": SSL_STEPS, "epochs": EPOCHS,
                            "steps_per_epoch": STEPS_PER_EPOCH, "batch_size": BATCH}})


@torch.no_grad()
def reconstruction(model, x):
    model.eval()
    rng = np.random.default_rng(9501)
    squared, interp, total = 0., 0., 0
    for batch in x.split(128):
        mask, base = mask_span(batch, rng)
        pred = base + model.decoder(model.encode(batch, mask)).transpose(1, 2)
        squared += float((pred[mask] - batch[mask]).square().sum())
        interp += float((base[mask] - batch[mask]).square().sum())
        total += int(mask.sum()) * BINS
    return {"native_masked_mse": squared / total, "linear_interpolation_mse": interp / total,
            "masked_values": total}


def evaluate(root):
    if (root / "evaluation.json").exists():
        raise ValueError("frozen evaluation already exists")
    selection = json.loads((root / "selection.json").read_text(encoding="utf-8"))
    if (selection["corpus_sha256"] != sha256(root / "corpus.npz") or
            selection["code_sha256"] != sha256(Path(__file__))):
        raise ValueError("frozen input or evaluation code changed")
    data, x, level = load_corpus(root)
    test = np.flatnonzero(data["split"] == "regression")
    site = np.flatnonzero(data["split"] == "site_holdout")
    predictions = {"regression_truth": data["y"][test], "regression_group": data["group"][test]}
    results = {}
    shuffle = np.random.default_rng(3005).permutation(FRAMES)
    for row in selection["models"]:
        name, variant = row["name"], row["variant"]
        model = Net(variant)
        path = root / f"{name}.pt"
        if sha256(path) != row["checkpoint_sha256"]:
            raise ValueError("classifier checkpoint checksum mismatch")
        model.load_state_dict(torch.load(path, weights_only=True))
        p, s = predict(model, x, level, test), predict(model, x, level, site)
        predictions[f"{name}_regression"] = p
        predictions[f"{name}_site"] = s
        shuffled = predict(model, x[:, shuffle], level, test)
        result = {"public_regression": score_sources(data, test, p),
                  "shuffled_time_control": score_sources(data, test, shuffled),
                  "native_unlabelled": {"n": len(site), "predicted_counts": np.bincount(s.argmax(1), minlength=3).tolist(),
                                        "occupancy_score_median": float(np.median(s[:, 1:].sum(1))),
                                        "accuracy_measured": False}}
        if variant.endswith("_ssl"):
            pre = root / f"{name}-pretrain.pt"
            if sha256(pre) != row["pretrain_sha256"]:
                raise ValueError("pretraining checkpoint checksum mismatch")
            model.load_state_dict(torch.load(pre, weights_only=True))
            result["native_reconstruction"] = reconstruction(model, x[site])
        results[name] = result
    np.savez_compressed(root / "predictions.npz", **predictions)
    write_json(root / "evaluation.json", {
        "evaluated_utc": now(), "selected": selection["selected"], "classes": CLASSES,
        "selection_sha256": sha256(root / "selection.json"), "predictions_sha256": sha256(root / "predictions.npz"),
        "public_test_role": "previously exposed regression family; no fresh independent room trial",
        "office_truth": "none for scored windows", "runtime_parity": False, "promoted": False,
        "models": results})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("train", "evaluate"))
    parser.add_argument("--run", required=True, type=Path)
    args = parser.parse_args()
    torch.set_num_threads(2)
    torch.use_deterministic_algorithms(True)
    lock = args.run / "training.lock"
    with lock.open("x") as f:
        f.write(str(os.getpid()))
    try:
        (train_run if args.action == "train" else evaluate)(args.run)
    finally:
        lock.unlink()


if __name__ == "__main__":
    main()

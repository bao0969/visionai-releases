"""Lightweight temporal behavior classifier: mean/std pooled pose-keypoint
features per sequence -> multinomial logistic regression trained with
plain-numpy gradient descent (no torch/sklearn dependency required).

This is the "rule engine first, then simple model" step from the spec
(prefer pose keypoints + temporal features + lightweight classifier before
trying TCN/GRU/Transformer). Only trains when real train/val/test sequences
exist; otherwise fails closed with NOT TRAINED.

Usage:
    python training/train_temporal_classifier.py \
        --sequences datasets/prepared/pose/sequences.jsonl \
        --split-manifest datasets/prepared/pose/split_manifest.json \
        --out training/checkpoints/temporal_lr.json
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np


def load_sequences(path: Path) -> list[dict]:
    return [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]


def featurize(seq: dict) -> np.ndarray:
    kp = np.array(seq["keypoints"], dtype=np.float64)  # [T, 132]
    mean = kp.mean(axis=0)
    std = kp.std(axis=0)
    # simple motion feature: frame-to-frame delta magnitude
    delta = np.diff(kp, axis=0)
    motion_mean = np.abs(delta).mean(axis=0) if len(delta) else np.zeros_like(mean)
    return np.concatenate([mean, std, motion_mean])


def build_dataset(sequences: list[dict], sample_ids: set[str], classes: list[str]):
    X, y = [], []
    for s in sequences:
        if s["sample_id"] not in sample_ids:
            continue
        label = s["visionai_label"]
        if label not in classes:
            continue
        X.append(featurize(s))
        y.append(classes.index(label))
    if not X:
        return None, None
    return np.stack(X), np.array(y)


def softmax(z: np.ndarray) -> np.ndarray:
    z = z - z.max(axis=1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=1, keepdims=True)


def train_logreg(X: np.ndarray, y: np.ndarray, n_classes: int, epochs: int = 500, lr: float = 0.05, l2: float = 1e-3):
    n, d = X.shape
    mu, sigma = X.mean(axis=0), X.std(axis=0) + 1e-8
    Xn = (X - mu) / sigma
    W = np.zeros((d, n_classes))
    b = np.zeros(n_classes)
    Y = np.eye(n_classes)[y]
    for _ in range(epochs):
        logits = Xn @ W + b
        probs = softmax(logits)
        grad_logits = (probs - Y) / n
        grad_W = Xn.T @ grad_logits + l2 * W
        grad_b = grad_logits.sum(axis=0)
        W -= lr * grad_W
        b -= lr * grad_b
    return {"W": W.tolist(), "b": b.tolist(), "mu": mu.tolist(), "sigma": sigma.tolist()}


def predict(model: dict, X: np.ndarray) -> np.ndarray:
    mu, sigma = np.array(model["mu"]), np.array(model["sigma"])
    W, b = np.array(model["W"]), np.array(model["b"])
    Xn = (X - mu) / sigma
    probs = softmax(Xn @ W + b)
    return probs


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--sequences", required=True, type=Path)
    parser.add_argument("--split-manifest", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--epochs", type=int, default=500)
    args = parser.parse_args()

    if not args.sequences.exists() or args.sequences.stat().st_size == 0:
        print(json.dumps({"status": "NOT TRAINED", "reason": "no sequence data"}))
        return
    if not args.split_manifest.exists():
        print(json.dumps({"status": "NOT TRAINED", "reason": "no split manifest"}))
        return

    # Parsed only to refuse a corrupt manifest; the splits come from each split's metadata.
    json.loads(args.split_manifest.read_text(encoding="utf-8"))
    sequences = load_sequences(args.sequences)
    if not sequences:
        print(json.dumps({"status": "NOT TRAINED", "reason": "sequence file is empty"}))
        return

    classes = sorted({s["visionai_label"] for s in sequences})
    if len(classes) < 2:
        print(json.dumps({"status": "NOT TRAINED", "reason": f"need >=2 classes, found {classes}"}))
        return

    split_dir = args.split_manifest.parent
    def sample_ids_for(split: str) -> set[str]:
        meta_path = split_dir / split / "metadata.json"
        if not meta_path.exists():
            return set()
        doc = json.loads(meta_path.read_text(encoding="utf-8"))
        return {s["sample_id"] for s in doc.get("samples", [])}

    train_ids = sample_ids_for("train")
    val_ids = sample_ids_for("val")
    test_ids = sample_ids_for("test")
    # A sequence in two splits is scored on data it was fitted (or tuned) on, and
    # its accuracy is then not evidence. Refuse rather than report it.
    overlap = (train_ids & val_ids) | (train_ids & test_ids) | (val_ids & test_ids)
    if overlap:
        print(json.dumps({"status": "NOT TRAINED", "reason": f"{len(overlap)} sample(s) in more than one split",
                          "examples": sorted(overlap)[:5]}))
        return

    X_train, y_train = build_dataset(sequences, train_ids, classes)
    X_val, y_val = build_dataset(sequences, val_ids, classes)
    X_test, y_test = build_dataset(sequences, test_ids, classes)

    if X_train is None or len(X_train) == 0:
        print(json.dumps({"status": "NOT TRAINED", "reason": "0 real training sequences"}))
        return
    if X_val is None or len(X_val) == 0:
        print(json.dumps({"status": "NOT TRAINED", "reason": "0 real validation sequences"}))
        return
    if X_test is None or len(X_test) == 0:
        print(json.dumps({"status": "NOT TRAINED", "reason": "0 real independent test sequences"}))
        return

    model = train_logreg(X_train, y_train, len(classes), epochs=args.epochs)
    model["classes"] = classes

    def accuracy(X, y):
        preds = predict(model, X).argmax(axis=1)
        return float((preds == y).mean())

    train_acc = accuracy(X_train, y_train)
    val_acc = accuracy(X_val, y_val)
    test_acc = accuracy(X_test, y_test)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(model, indent=2), encoding="utf-8")

    print(json.dumps({
        "status": "TRAINED",
        "classes": classes,
        "train_samples": int(len(X_train)),
        "val_samples": int(len(X_val)),
        "test_samples": int(len(X_test)),
        "train_accuracy": round(train_acc, 4),
        "val_accuracy": round(val_acc, 4),
        "test_accuracy": round(test_acc, 4),
        "checkpoint": str(args.out),
    }))


if __name__ == "__main__":
    main()

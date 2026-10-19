"""Transparent metrics without scikit-learn; overlapping windows are correlated."""
import numpy as np


def metrics(y, prediction, classes=3):
    y, prediction = np.asarray(y, int), np.asarray(prediction, int)
    if y.shape != prediction.shape:
        raise ValueError("prediction length differs from labels")
    matrix = np.zeros((classes, classes), dtype=int)
    np.add.at(matrix, (y, prediction), 1)
    diagonal = np.diag(matrix)
    precision = np.divide(diagonal, matrix.sum(0), out=np.zeros(classes, float), where=matrix.sum(0) != 0)
    recall = np.divide(diagonal, matrix.sum(1), out=np.zeros(classes, float), where=matrix.sum(1) != 0)
    f1 = np.divide(2 * precision * recall, precision + recall, out=np.zeros(classes, float), where=precision + recall != 0)
    empty_n = int((y == 0).sum())
    false = int(((y == 0) & (prediction != 0)).sum())
    return {"windows": len(y), "class_support": matrix.sum(1).tolist(),
            "missing_test_classes": np.flatnonzero(matrix.sum(1) == 0).tolist(),
            "accuracy": float(diagonal.sum() / len(y)) if len(y) else None,
            "macro_f1": float(f1.mean()), "precision": precision.tolist(), "recall": recall.tolist(),
            "confusion": matrix.tolist(), "static_recall": float(recall[1]) if classes == 3 else None,
            "empty_windows": empty_n, "false_presence_windows": false,
            "empty_false_presence_rate": false / empty_n if empty_n else None,
            "empty_stride_hours": empty_n * 2.5 / 3600,
            "false_presence_window_decisions_per_hour": false / (empty_n * 2.5 / 3600) if empty_n else None}


def breakdown(y, pred, owners, records, classes):
    result = {"overall": metrics(y, pred, classes), "sessions": {}}
    for owner in np.unique(owners):
        mask = owners == owner
        result["sessions"][records[owner].id] = metrics(y[mask], pred[mask], classes)
    for rx in ("RX1", "RX2"):
        mask = np.asarray([records[i].receiver.endswith(rx) for i in owners])
        if mask.any():
            result[rx] = metrics(y[mask], pred[mask], classes)
    return result

"""Bounded CPU training with train-only transforms and resumable checkpoints."""
import copy
import json
import math
import random
import threading
import time

import numpy as np
import torch

from .metrics import metrics
from .models import Classifier, augment


def rss_bytes():
    # Windows GetProcessMemoryInfo needs no extra dependency. On POSIX use /proc.
    import os
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD)] + [
                (name, ctypes.c_size_t) for name in ("PeakWorkingSetSize", "WorkingSetSize", "QuotaPeakPagedPoolUsage",
                                                    "QuotaPagedPoolUsage", "QuotaPeakNonPagedPoolUsage",
                                                    "QuotaNonPagedPoolUsage", "PagefileUsage", "PeakPagefileUsage")]
        counters = Counters()
        counters.cb = ctypes.sizeof(counters)
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.GetCurrentProcess.restype = wintypes.HANDLE
        get_info = ctypes.WinDLL("psapi", use_last_error=True).GetProcessMemoryInfo
        get_info.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
        get_info.restype = wintypes.BOOL
        if not get_info(kernel.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
            raise OSError(ctypes.get_last_error())
        return counters.WorkingSetSize
    with open("/proc/self/statm", encoding="ascii") as f:
        return int(f.read().split()[1]) * os.sysconf("SC_PAGE_SIZE")


class PeakRSS:
    def __enter__(self):
        self.peak = rss_bytes()
        self.stop = threading.Event()

        def sample():
            while not self.stop.wait(0.02):
                self.peak = max(self.peak, rss_bytes())
        self.thread = threading.Thread(target=sample, daemon=True)
        self.thread.start()
        return self

    def __exit__(self, *args):
        self.peak = max(self.peak, rss_bytes())
        self.stop.set()
        self.thread.join()


def logits(model, x):
    model.eval()
    with torch.inference_mode():
        return torch.cat([model(x[i:i + 256]) for i in range(0, len(x), 256)]).numpy()


def latency(model, x):
    model.eval()
    durations = []
    with torch.inference_mode():
        for i in range(220):
            item = x[i % len(x):i % len(x) + 1]
            start = time.perf_counter_ns()
            model(item)
            if i >= 20:
                durations.append((time.perf_counter_ns() - start) / 1e6)
    return {"median_ms": float(np.median(durations)), "p95_ms": float(np.percentile(durations, 95)),
            "batch_size": 1, "measurements": len(durations), "includes_feature_extraction": model.kind == "logistic"}


def fit(kind, train_x, train_y, val_x, val_y, classes, hz, seed, config, checkpoint, log, resume=False, deadline=None):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.set_num_threads(8)
    model = Classifier(kind, train_x.shape[-1], classes, hz)
    optimizer = torch.optim.AdamW(model.parameters(), lr=config["lr"], weight_decay=0.01)
    epochs = config["logistic_epochs"] if kind == "logistic" else config["epochs"]
    counts = np.bincount(train_y.numpy(), minlength=classes)
    if np.any(counts == 0):
        raise ValueError(f"missing training class: {counts}")
    weights = torch.tensor(counts.sum() / (classes * counts), dtype=torch.float32)
    criterion = torch.nn.CrossEntropyLoss(weight=weights)
    best_score, best, stale, start_epoch, history = -1, None, 0, 0, []
    # Fingerprint prevents --resume silently reusing different data/configuration.
    import hashlib
    signature = hashlib.sha256(json.dumps({"config": config, "kind": kind, "seed": seed,
                                          "shape": list(train_x.shape), "classes": classes}, sort_keys=True).encode()
                               + train_x.numpy().tobytes() + train_y.numpy().tobytes()
                               + val_x.numpy().tobytes() + val_y.numpy().tobytes()).hexdigest()
    if resume and checkpoint.exists():
        saved = torch.load(checkpoint, weights_only=False, map_location="cpu")
        if saved["signature"] != signature:
            raise ValueError("resume checkpoint data/configuration mismatch")
        model.load_state_dict(saved["model"])
        optimizer.load_state_dict(saved["optimizer"])
        best_score, best, stale, start_epoch = saved["best_score"], saved["best"], saved["stale"], saved["epoch"] + 1
        history = saved["history"]
        torch.set_rng_state(saved["torch_rng"])
    started = time.monotonic()
    with PeakRSS() as peak:
        for epoch in range(start_epoch, epochs):
            if stale >= config["patience"]:
                break
            if deadline is not None and time.monotonic() >= deadline:
                raise TimeoutError("45-minute benchmark budget exhausted before configuration completed")
            model.train()
            # Uniform epoch subsampling is train-only and resampled every epoch.
            indices = torch.randperm(len(train_x))[:config["epoch_windows"]]
            warmup = min(1.0, (epoch + 1) / 2)
            multiplier = warmup * 0.5 * (1 + math.cos(math.pi * max(0, epoch - 1) / max(1, epochs - 1)))
            for group in optimizer.param_groups:
                group["lr"] = config["lr"] * multiplier
            losses = []
            for indices_batch in indices.split(config["batch_size"]):
                x = augment(train_x[indices_batch], True, 8 if hz == 5 else 32)
                optimizer.zero_grad(set_to_none=True)
                loss = criterion(model(x), train_y[indices_batch])
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
                losses.append(float(loss.detach()))
            score = metrics(val_y.numpy(), logits(model, val_x).argmax(1), classes)["macro_f1"]
            improved = score > best_score + 1e-6
            if improved:
                best_score, best, stale = score, copy.deepcopy(model.state_dict()), 0
            else:
                stale += 1
            row = {"event": "epoch", "checkpoint": checkpoint.name, "epoch": epoch + 1,
                   "loss": float(np.mean(losses)), "validation_macro_f1": score}
            history.append(row)
            with log.open("a", encoding="utf-8") as f:
                f.write(json.dumps(row) + "\n")
            torch.save({"signature": signature, "model": model.state_dict(), "optimizer": optimizer.state_dict(),
                        "best": best, "best_score": best_score, "epoch": epoch, "stale": stale,
                        "torch_rng": torch.get_rng_state(), "history": history}, checkpoint)
    model.load_state_dict(best)
    return model, {"validation_macro_f1": best_score, "epochs_completed": len(history), "history": history,
                   "train_seconds": time.monotonic() - started, "peak_process_rss_bytes": peak.peak,
                   "parameters": sum(p.numel() for p in model.parameters())}

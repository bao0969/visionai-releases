"""CPU models using the workstation's existing SciPy/PyTorch runtimes.

No new native extension, scikit-learn, unsafe pickle or server dependency.
Checkpoints contain numeric NPZ arrays / weights-only PyTorch state dictionaries.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from scipy.optimize import minimize
from scipy.special import expit


class Logistic:
    def __init__(self, c=1., gamma=0.):
        self.c, self.gamma = c, gamma
        self.fit_info = {}

    def transform(self, x):
        x = (np.asarray(x, np.float64) - self.mean) / self.scale
        if self.gamma:
            distance = np.maximum((x * x).sum(1)[:, None] + (self.centers ** 2).sum(1)
                                  - 2 * x @ self.centers.T, 0)
            return np.exp(-self.gamma * distance / x.shape[1])
        return x

    def fit(self, x, y, validation=None):
        self.mean = np.asarray(x, np.float64).mean(0)
        self.scale = np.asarray(x, np.float64).std(0)
        self.scale[self.scale < 1e-6] = 1.
        self.centers = ((x - self.mean) / self.scale)[
            np.random.default_rng(17).permutation(len(x))[:min(128, len(x))]]
        design = np.column_stack([self.transform(x), np.ones(len(x))])
        y = np.asarray(y, np.float64)
        counts = np.bincount(y.astype(int), minlength=2)
        if (counts == 0).any():
            raise ValueError("both occupancy labels required in training")
        weights = len(y) / (2 * counts[y.astype(int)])

        def objective(coef):
            z = design @ coef
            loss = (weights * (np.logaddexp(0, z) - y * z)).sum() + (coef[:-1] ** 2).sum() / (2 * self.c)
            gradient = design.T @ (weights * (expit(z) - y))
            gradient[:-1] += coef[:-1] / self.c
            return loss / len(y), gradient / len(y)

        result = minimize(objective, np.zeros(design.shape[1]), jac=True, method="L-BFGS-B",
                          options={"maxiter": 1500, "gtol": 1e-7, "ftol": 1e-11})
        if not result.success:
            raise ValueError("logistic optimizer did not converge")
        self.coef = result.x
        self.fit_info = {"optimizer": "scipy L-BFGS-B", "converged": True,
                         "iterations": int(result.nit), "final_loss": float(result.fun)}
        return self

    def predict_proba(self, x):
        score = expit(self.transform(x) @ self.coef[:-1] + self.coef[-1])
        return np.column_stack([1 - score, score])

    def save(self, path):
        np.savez_compressed(path, kind=np.asarray("logistic"), c=self.c, gamma=self.gamma,
                            mean=self.mean, scale=self.scale, centers=self.centers, coef=self.coef)


class Temporal:
    def __init__(self, kind):
        self.kind = kind
        self.fit_info = {}

    def fit(self, x, y, validation):
        import torch
        from .models import Classifier
        torch.set_num_threads(4)
        torch.manual_seed(17)
        self.net = Classifier(self.kind, 11, classes=2)
        optimizer = torch.optim.AdamW(self.net.parameters(), lr=.002, weight_decay=.01)
        xx, yy = torch.tensor(x), torch.tensor(y, dtype=torch.long)
        vx, vy = torch.tensor(validation[0]), torch.tensor(validation[1], dtype=torch.long)
        counts = np.bincount(y.astype(int), minlength=2)
        weight = torch.tensor(len(y) / (2 * counts), dtype=torch.float32)
        best_loss, best_state, best_epoch, stale = float("inf"), None, 0, 0
        generator = torch.Generator().manual_seed(17)
        for epoch in range(100):
            self.net.train()
            for batch in torch.randperm(len(x), generator=generator).split(128):
                optimizer.zero_grad()
                loss = torch.nn.functional.cross_entropy(self.net(xx[batch]), yy[batch], weight=weight)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(self.net.parameters(), 5)
                optimizer.step()
            self.net.eval()
            with torch.no_grad():
                val_loss = float(torch.nn.functional.cross_entropy(self.net(vx), vy, weight=weight))
            if val_loss < best_loss - 1e-5:
                best_loss, best_epoch, stale = val_loss, epoch + 1, 0
                best_state = {k: v.detach().clone() for k, v in self.net.state_dict().items()}
            else:
                stale += 1
            if stale >= 15:
                break
        self.net.load_state_dict(best_state)
        self.fit_info = {"epochs": epoch + 1, "selected_epoch": best_epoch,
                         "validation_loss": best_loss, "selection": "validation BCE patience 15, max 100"}
        return self

    def predict_proba(self, x):
        import torch
        self.net.eval()
        with torch.no_grad():
            return torch.softmax(self.net(torch.tensor(x, dtype=torch.float32)), dim=1).numpy()

    def save(self, path):
        import torch
        torch.save({"kind": self.kind, "state": self.net.state_dict()}, path)


def load(path):
    path = Path(path)
    if path.suffix == ".npz":
        with np.load(path, allow_pickle=False) as z:
            model = Logistic(float(z["c"]), float(z["gamma"]))
            model.mean, model.scale, model.centers, model.coef = (z[k] for k in ("mean", "scale", "centers", "coef"))
        return model
    import torch
    from .models import Classifier
    saved = torch.load(path, weights_only=True, map_location="cpu")
    model = Temporal(saved["kind"])
    model.net = Classifier(model.kind, 11, classes=2)
    model.net.load_state_dict(saved["state"])
    return model

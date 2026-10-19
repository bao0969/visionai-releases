"""Small fixed CPU architectures; no test-driven architecture selection."""
import math

import torch
from torch import nn

NEURAL = ("cnn", "tcn", "transformer", "cnn_transformer")
MODELS = ("logistic", *NEURAL)


def statistics(x, hz):
    """[batch,time,channel] -> mean/std/p10/p50/p90/AC1/AC5/3 FFT bands."""
    centered = x - x.mean(dim=1, keepdim=True)
    out = [x.mean(1), x.std(1, unbiased=False)]
    out.extend(torch.quantile(x, q, dim=1) for q in (0.1, 0.5, 0.9))
    for lag in (1, 5):
        left, right = centered[:, :-lag], centered[:, lag:]
        out.append((left * right).mean(1) / (left.square().mean(1) * right.square().mean(1)).sqrt().clamp_min(1e-6))
    power = torch.fft.rfft(centered, dim=1).abs().square() / x.shape[1] ** 2
    frequencies = torch.fft.rfftfreq(x.shape[1], d=1 / hz)
    for low, high in ((0, 0.5), (0.5, 1.5), (1.5, hz / 2 + 0.01)):
        mask = (frequencies > low) & (frequencies <= high)
        out.append(power[:, mask].sum(1))
    return torch.cat(out, 1)


class Residual(nn.Module):
    def __init__(self, width, dilation):
        super().__init__()
        self.layers = nn.Sequential(nn.Conv1d(width, width, 3, padding=dilation, dilation=dilation), nn.GELU(),
                                    nn.Conv1d(width, width, 3, padding=dilation, dilation=dilation))

    def forward(self, x):
        return torch.nn.functional.gelu(x + self.layers(x))


class Classifier(nn.Module):
    def __init__(self, kind, channels, classes=3, hz=5):
        super().__init__()
        self.kind, self.hz = kind, hz
        width = 16
        if kind == "logistic":
            self.head = nn.Linear(channels * 10, classes)
            return
        self.pool = nn.AvgPool1d(4) if hz == 20 else nn.Identity()
        if kind in ("cnn", "cnn_transformer"):
            self.front = nn.Sequential(nn.Conv1d(channels, width, 5, padding=2, stride=2), nn.GELU(),
                                       nn.Conv1d(width, width, 3, padding=1), nn.GELU())
        else:
            self.front = nn.Sequential(nn.Conv1d(channels, width, 1), nn.GELU())
        if kind == "tcn":
            self.temporal = nn.Sequential(*(Residual(width, d) for d in (1, 2, 4)))
        elif "transformer" in kind:
            layer = nn.TransformerEncoderLayer(width, nhead=2, dim_feedforward=32, dropout=0.1,
                                               batch_first=True, activation="gelu")
            self.temporal = nn.TransformerEncoder(layer, 1, enable_nested_tensor=False)
            t = torch.arange(200).float()[:, None]
            scale = torch.exp(torch.arange(0, width, 2).float() * (-math.log(10000) / width))
            pos = torch.zeros(200, width)
            pos[:, 0::2], pos[:, 1::2] = torch.sin(t * scale), torch.cos(t * scale)
            self.register_buffer("position", pos)
        else:
            self.temporal = nn.Identity()
        self.head = nn.Linear(width, classes)

    def forward(self, x):
        if self.kind == "logistic":
            return self.head(statistics(x, self.hz))
        x = self.front(self.pool(x.transpose(1, 2)))
        if "transformer" in self.kind:
            x = x.transpose(1, 2)
            x = self.temporal(x + self.position[:x.shape[1]])
            return self.head(x.mean(1))
        return self.head(self.temporal(x).mean(2))


def augment(x, training, amplitude_channels):
    """Called only on training batches; validation/test return exact input."""
    if not training:
        return x
    x = x.clone()
    x[:, :, :amplitude_channels] *= torch.empty(len(x), 1, 1).uniform_(0.9, 1.1)
    x[:, :, :amplitude_channels] += torch.randn_like(x[:, :, :amplitude_channels]) * 0.015
    # Preserve A's binary missing-value mask, moving it with its report.
    shifts = torch.randint(-3, 4, (len(x),))
    grid = (torch.arange(x.shape[1])[None, :] + shifts[:, None]) % x.shape[1]
    return x.gather(1, grid[:, :, None].expand_as(x))

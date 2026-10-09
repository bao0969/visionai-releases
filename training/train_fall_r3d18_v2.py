from pathlib import Path
import csv, json, random, re, os
import cv2
import numpy as np
import torch
import torch.nn as nn
from torch.utils.data import Dataset, DataLoader
from torchvision.models.video import r3d_18, R3D_18_Weights

SEED = 42
EPOCHS = 20
FRAMES = 32
SIZE = 112
BATCH = 4

random.seed(SEED)
np.random.seed(SEED)
torch.manual_seed(SEED)
torch.cuda.manual_seed_all(SEED)

device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
if device.type != "cuda":
    raise SystemExit("CUDA NOT AVAILABLE")

torch.backends.cudnn.benchmark = True

search_root = Path("datasets/external/vps-pack/gmdcsa24-fall")
subject1 = next(search_root.rglob("Subject 1"), None)
if subject1 is None:
    raise SystemExit("Không tìm thấy Subject 1")

ROOT = subject1.parent
print("DATASET ROOT:", ROOT)

records = []
for video in sorted(ROOT.rglob("*.mp4")):
    m = re.search(r"Subject\s*(\d+)", str(video), re.I)
    if not m:
        continue

    parts = [p.lower() for p in video.parts]

    if "fall" in parts:
        label = 1
        label_name = "fall"
    elif "adl" in parts:
        label = 0
        label_name = "adl"
    else:
        continue

    records.append({
        "path": str(video),
        "subject": int(m.group(1)),
        "label": label,
        "label_name": label_name,
    })

if not records:
    raise SystemExit("Không tìm thấy video Fall/ADL")

subjects = sorted({r["subject"] for r in records})
rng = random.Random(SEED)
rng.shuffle(subjects)

n = len(subjects)
n_train = max(1, int(n * 0.60))
n_val = max(1, int(n * 0.20))

train_subjects = set(subjects[:n_train])
val_subjects = set(subjects[n_train:n_train+n_val])
test_subjects = set(subjects[n_train+n_val:])

if not test_subjects:
    test_subjects = {subjects[-1]}
    train_subjects.discard(subjects[-1])

def split_of(s):
    if s in train_subjects: return "train"
    if s in val_subjects: return "val"
    return "test"

for r in records:
    r["split"] = split_of(r["subject"])

for split in ("train", "val", "test"):
    rs = [r for r in records if r["split"] == split]
    print(
        split,
        "videos=", len(rs),
        "subjects=", sorted({r["subject"] for r in rs}),
        "ADL=", sum(r["label"] == 0 for r in rs),
        "FALL=", sum(r["label"] == 1 for r in rs),
    )
    if not rs or len({r["label"] for r in rs}) < 2:
        raise SystemExit(f"{split} không có đủ 2 class")

RUN = Path("runs/visionai/fall_r3d18_v2")
WEIGHTS = RUN / "weights"
REPORT = Path("reports/vps-2026-09-15")

WEIGHTS.mkdir(parents=True, exist_ok=True)
REPORT.mkdir(parents=True, exist_ok=True)

manifest = {
    "seed": SEED,
    "root": str(ROOT),
    "train_subjects": sorted(train_subjects),
    "val_subjects": sorted(val_subjects),
    "test_subjects": sorted(test_subjects),
    "records": records,
}
(REPORT / "fall-r3d18-v2-split.json").write_text(
    json.dumps(manifest, indent=2), encoding="utf-8"
)

(RUN / "args.yaml").write_text(
f"""model: r3d_18
pretrained: Kinetics400
task: fall_temporal_classification
classes:
  0: adl
  1: fall
frames: {FRAMES}
image_size: {SIZE}
batch: {BATCH}
epochs: {EPOCHS}
split_policy: subject
seed: {SEED}
""", encoding="utf-8"
)

MEAN = torch.tensor([0.43216, 0.394666, 0.37645]).view(3,1,1,1)
STD = torch.tensor([0.22803, 0.22145, 0.216989]).view(3,1,1,1)


def load_clip(path, position=0.5):
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise RuntimeError(f"Cannot open {path}")

    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0

    if total <= 0:
        cap.release()
        raise RuntimeError(f"No frames {path}")

    # lấy ~4 giây temporal context
    span = min(total, max(FRAMES, int(fps * 4.0)))

    center = int(position * max(total - 1, 0))
    start_frame = max(0, min(total - span, center - span // 2))
    end_frame = min(total - 1, start_frame + span - 1)

    # Seek once, then decode sequentially. Repeated cap.set() for every sampled
    # frame is extremely slow on H.264 MP4 and was starving the GPU.
    indices = np.linspace(start_frame, end_frame, FRAMES).astype(int)
    wanted = set(int(i) for i in indices)
    frames_by_idx = {}

    cap.set(cv2.CAP_PROP_POS_FRAMES, int(start_frame))
    idx = int(start_frame)
    last_frame = None
    while idx <= end_frame:
        ok, frame = cap.read()
        if not ok:
            break
        if idx in wanted:
            frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            frame = cv2.resize(frame, (SIZE, SIZE), interpolation=cv2.INTER_AREA)
            frames_by_idx[idx] = frame
            last_frame = frame
        idx += 1

    cap.release()

    if not frames_by_idx:
        raise RuntimeError(f"Decode failed {path}")

    frames = []
    fallback = last_frame
    for target in indices:
        frame = frames_by_idx.get(int(target))
        if frame is None:
            if frames:
                frame = frames[-1]
            else:
                frame = fallback
        frames.append(frame.copy())

    arr = np.stack(frames[:FRAMES]).astype(np.float32) / 255.0
    x = torch.from_numpy(arr).permute(3,0,1,2)
    x = (x - MEAN) / STD
    return x


class FallDataset(Dataset):
    def __init__(self, items, training=False):
        self.training = training
        self.samples = []

        # 3 temporal views / video
        # đầu - giữa - cuối
        positions = [0.25, 0.50, 0.75]

        for item in items:
            for pos in positions:
                self.samples.append((item, pos))

    def __len__(self):
        return len(self.samples)

    def __getitem__(self, idx):
        r, pos = self.samples[idx]

        # jitter temporal nhỏ khi train
        if self.training:
            pos = min(0.90, max(0.10, pos + random.uniform(-0.10, 0.10)))

        x = load_clip(r["path"], pos)

        if self.training and random.random() < 0.5:
            x = torch.flip(x, dims=[3])

        return x, int(r["label"])

train_items = [r for r in records if r["split"] == "train"]
val_items   = [r for r in records if r["split"] == "val"]
test_items  = [r for r in records if r["split"] == "test"]

train_ds = FallDataset(train_items, True)
val_ds = FallDataset(val_items, False)
test_ds = FallDataset(test_items, False)

LOADER_WORKERS = min(4, max(1, (os.cpu_count() or 2) // 4))

train_loader = DataLoader(
    train_ds, batch_size=BATCH, shuffle=True,
    num_workers=LOADER_WORKERS, pin_memory=True,
    persistent_workers=True, prefetch_factor=2
)
val_loader = DataLoader(
    val_ds, batch_size=BATCH, shuffle=False,
    num_workers=LOADER_WORKERS, pin_memory=True,
    persistent_workers=True, prefetch_factor=2
)
test_loader = DataLoader(
    test_ds, batch_size=BATCH, shuffle=False,
    num_workers=LOADER_WORKERS, pin_memory=True,
    persistent_workers=True, prefetch_factor=2
)
print("DataLoader workers:", LOADER_WORKERS)

print("Loading pretrained R3D-18...")
model = r3d_18(weights=R3D_18_Weights.DEFAULT)

for p in model.parameters():
    p.requires_grad = False

for p in model.layer4.parameters():
    p.requires_grad = True

model.fc = nn.Linear(model.fc.in_features, 2)
model = model.to(device)

counts = np.bincount([r["label"] for r in train_items], minlength=2)
weights = counts.sum() / (2.0 * np.maximum(counts, 1))
criterion = nn.CrossEntropyLoss(
    weight=torch.tensor(weights, dtype=torch.float32, device=device)
)

optimizer = torch.optim.AdamW(
    [p for p in model.parameters() if p.requires_grad],
    lr=1e-4,
    weight_decay=1e-4,
)

scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(
    optimizer, T_max=EPOCHS
)

scaler = torch.amp.GradScaler('cuda', enabled=True)

LAST = WEIGHTS / "last.pt"
BEST = WEIGHTS / "best.pt"

start_epoch = 1
best_f1 = -1.0

if LAST.exists():
    print("RESUME:", LAST)
    ckpt = torch.load(LAST, map_location=device)
    model.load_state_dict(ckpt["model"])
    optimizer.load_state_dict(ckpt["optimizer"])
    if "scheduler" in ckpt:
        scheduler.load_state_dict(ckpt["scheduler"])
    else:
        scheduler.last_epoch = int(ckpt["epoch"])
        scheduler._last_lr = [g["lr"] for g in optimizer.param_groups]
    if "scaler" in ckpt:
        scaler.load_state_dict(ckpt["scaler"])
    start_epoch = int(ckpt["epoch"]) + 1
    best_f1 = float(ckpt.get("best_f1", -1.0))
    print("Resume from epoch", start_epoch)

def evaluate(loader):
    model.eval()
    ys, ps = [], []
    loss_sum = 0.0

    with torch.no_grad():
        for x, y in loader:
            x = x.to(device, non_blocking=True)
            y = y.to(device, non_blocking=True)

            with torch.amp.autocast('cuda', enabled=True):
                logits = model(x)
                loss = criterion(logits, y)

            loss_sum += loss.item() * len(y)
            pred = logits.argmax(1)

            ys.extend(y.cpu().tolist())
            ps.extend(pred.cpu().tolist())

    tp = sum(y == 1 and p == 1 for y,p in zip(ys, ps, strict=True))
    tn = sum(y == 0 and p == 0 for y,p in zip(ys, ps, strict=True))
    fp = sum(y == 0 and p == 1 for y,p in zip(ys, ps, strict=True))
    fn = sum(y == 1 and p == 0 for y,p in zip(ys, ps, strict=True))

    acc = (tp + tn) / max(len(ys), 1)
    precision = tp / max(tp + fp, 1)
    recall = tp / max(tp + fn, 1)
    f1 = 2 * precision * recall / max(precision + recall, 1e-12)

    return {
        "loss": loss_sum / max(len(ys), 1),
        "accuracy": acc,
        "precision_fall": precision,
        "recall_fall": recall,
        "f1_fall": f1,
        "tp": tp, "tn": tn, "fp": fp, "fn": fn,
    }

RESULTS = RUN / "results.csv"

if not RESULTS.exists():
    with RESULTS.open("w", newline="") as f:
        csv.writer(f).writerow([
            "epoch","train_loss","val_loss","val_accuracy",
            "val_precision_fall","val_recall_fall","val_f1_fall","lr"
        ])

bad_epochs = 0
patience = 6

for epoch in range(start_epoch, EPOCHS + 1):
    model.train()
    total_loss = 0.0
    seen = 0

    for x, y in train_loader:
        x = x.to(device, non_blocking=True)
        y = y.to(device, non_blocking=True)

        optimizer.zero_grad(set_to_none=True)

        with torch.amp.autocast('cuda', enabled=True):
            logits = model(x)
            loss = criterion(logits, y)

        scaler.scale(loss).backward()
        scaler.step(optimizer)
        scaler.update()

        total_loss += loss.item() * len(y)
        seen += len(y)

    scheduler.step()

    train_loss = total_loss / max(seen, 1)
    vm = evaluate(val_loader)

    row = [
        epoch,
        round(train_loss,6),
        round(vm["loss"],6),
        round(vm["accuracy"],4),
        round(vm["precision_fall"],4),
        round(vm["recall_fall"],4),
        round(vm["f1_fall"],4),
        optimizer.param_groups[0]["lr"],
    ]

    with RESULTS.open("a", newline="") as f:
        csv.writer(f).writerow(row)

    improved = vm["f1_fall"] > best_f1
    if improved:
        best_f1 = vm["f1_fall"]

    checkpoint = {
        "epoch": epoch,
        "model": model.state_dict(),
        "optimizer": optimizer.state_dict(),
        "scheduler": scheduler.state_dict(),
        "scaler": scaler.state_dict(),
        "best_f1": best_f1,
        "classes": ["adl","fall"],
        "frames": FRAMES,
        "size": SIZE,
    }
    torch.save(checkpoint, LAST)

    if improved:
        torch.save(checkpoint, BEST)
        bad_epochs = 0
    else:
        bad_epochs += 1

    print(
        f"EPOCH {epoch}/{EPOCHS} "
        f"train_loss={train_loss:.4f} "
        f"val_acc={vm['accuracy']:.3f} "
        f"P={vm['precision_fall']:.3f} "
        f"R={vm['recall_fall']:.3f} "
        f"F1={vm['f1_fall']:.3f} "
        f"{'BEST' if improved else ''}"
    )

    if bad_epochs >= patience:
        print("EARLY STOP")
        break

print("Loading best checkpoint:", BEST)
best = torch.load(BEST, map_location=device)
model.load_state_dict(best["model"])

test_metrics = evaluate(test_loader)
print("===== INDEPENDENT TEST =====")
print(json.dumps(test_metrics, indent=2))

(REPORT / "fall-r3d18-v2-test.json").write_text(
    json.dumps(test_metrics, indent=2), encoding="utf-8"
)

print("BEST:", BEST)
print("LAST:", LAST)
print("TRAIN COMPLETE")

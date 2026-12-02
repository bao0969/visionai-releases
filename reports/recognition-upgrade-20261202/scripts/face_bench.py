"""SFace (shipped) vs AdaFace IR-101 on LFW, with the app's alignment.

1. Detect (YuNet 2023mar) and align (OpenCV alignCrop, the 112 ArcFace template the
   app's TypeScript pipeline reproduces) every LFW image; the face nearest the
   centre is the subject.
2. Embeddings of clean crops and of CCTV-like degraded crops (crop shrunk to W px,
   JPEG q60, enlarged back to 112).
3. Metrics: LFW 10-fold accuracy (6,000 pairs); 1:1 TAR at FAR 1e-3/1e-4/1e-5
   over all genuine pairs and 2,000,000 random impostor pairs; open-set
   identification (enrolled gallery of 3 images per person, probes from enrolled
   and never-enrolled people): correct-name rate when wrong names are held to
   1e-3 / 1e-4 of probes.
Usage: python face_bench.py <repo> <lfw dir> <pairs.txt> <adaface.onnx> <out dir>
"""
import json
import os
import sys
import time

import cv2
import numpy as np
import onnxruntime as ort

repo, lfw, pairs_path, adaface_path, out = sys.argv[1:6]
os.makedirs(out, exist_ok=True)
rng = np.random.default_rng(3)

# ---------------------------------------------------------------- alignment
cache = os.path.join(out, "aligned.npz")
if os.path.exists(cache):
    z = np.load(cache, allow_pickle=True)
    crops, names, files = z["crops"], list(z["names"]), list(z["files"])
else:
    det = cv2.FaceDetectorYN.create(os.path.join(repo, "public/models/face/yunet-2023mar.onnx"), "", (320, 320), 0.6, 0.3, 5000)
    rec = cv2.FaceRecognizerSF.create(os.path.join(repo, "public/models/face/sface-2021dec.onnx"), "")
    crops, names, files = [], [], []
    for person in sorted(os.listdir(lfw)):
        for f in sorted(os.listdir(os.path.join(lfw, person))):
            img = cv2.imread(os.path.join(lfw, person, f))
            det.setInputSize((img.shape[1], img.shape[0]))
            _, faces = det.detect(img)
            if faces is None:
                continue
            c = np.array([img.shape[1] / 2, img.shape[0] / 2])
            face = min(faces, key=lambda r: np.linalg.norm(r[:2] + r[2:4] / 2 - c))
            crops.append(rec.alignCrop(img, face))
            names.append(person)
            files.append(f)
    crops = np.stack(crops)
    np.savez(cache, crops=crops, names=np.array(names), files=np.array(files))
print("aligned", len(crops), flush=True)
ident = np.array(names)


def degrade(crop, width):
    small = cv2.resize(crop, (width, width), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, 60])
    return cv2.resize(cv2.imdecode(buf, cv2.IMREAD_COLOR), (112, 112), interpolation=cv2.INTER_LINEAR)


# ---------------------------------------------------------------- embeddings
sface = cv2.FaceRecognizerSF.create(os.path.join(repo, "public/models/face/sface-2021dec.onnx"), "")
ada = ort.InferenceSession(adaface_path, providers=["CPUExecutionProvider"])


def embed_sface(batch):
    return np.stack([sface.feature(c)[0] for c in batch])


def embed_ada(batch):
    x = (batch[:, :, :, ::-1].astype(np.float32) / 255 - 0.5) / 0.5  # BGR->RGB
    return ada.run(None, {"faces": x.transpose(0, 3, 1, 2).copy()})[0]


def embeddings(tag, model, fn, variant):
    path = os.path.join(out, f"emb-{tag}-{variant}.npy")
    if os.path.exists(path):
        return np.load(path)
    started = time.time()
    res = []
    for i in range(0, len(crops), 64):
        batch = crops[i:i + 64]
        if variant != "clean":
            batch = np.stack([degrade(c, int(variant)) for c in batch])
        res.append(fn(batch))
    e = np.concatenate(res).astype(np.float32)
    np.save(path, e)
    print(tag, variant, e.shape, round(time.time() - started), "s", flush=True)
    return e


def unit(e):
    return e / np.linalg.norm(e, axis=1, keepdims=True)


# ---------------------------------------------------------------- metrics
index = {(n, f): i for i, (n, f) in enumerate(zip(names, files, strict=True))}


def lfw_accuracy(e):
    e = unit(e)
    lines = open(pairs_path).read().strip().split("\n")[1:]
    sims, same = [], []
    for line in lines:
        p = line.split("\t")
        if len(p) == 3:
            a, b = (p[0], f"{p[0]}_{int(p[1]):04d}.jpg"), (p[0], f"{p[0]}_{int(p[2]):04d}.jpg")
        else:
            a, b = (p[0], f"{p[0]}_{int(p[1]):04d}.jpg"), (p[2], f"{p[2]}_{int(p[3]):04d}.jpg")
        if a in index and b in index:
            sims.append(float(e[index[a]] @ e[index[b]]))
            same.append(len(p) == 3)
    sims, same = np.array(sims), np.array(same)
    folds = np.array_split(np.arange(len(sims)), 10)
    accs = []
    for k in range(10):
        test = folds[k]
        train = np.concatenate([folds[j] for j in range(10) if j != k])
        ts = np.unique(sims[train])
        best = max(ts[::max(1, len(ts) // 2000)], key=lambda t: ((sims[train] >= t) == same[train]).mean())
        accs.append(((sims[test] >= best) == same[test]).mean())
    return float(np.mean(accs)), len(sims)


by_id = {}
for i, n in enumerate(names):
    by_id.setdefault(n, []).append(i)
gen = np.array([(a, b) for idx in by_id.values() if len(idx) > 1 for x, a in enumerate(idx) for b in idx[x + 1:]])
imp_a = rng.integers(0, len(names), 2_500_000)
imp_b = rng.integers(0, len(names), 2_500_000)
keep = ident[imp_a] != ident[imp_b]
imp = np.stack([imp_a[keep], imp_b[keep]], 1)[:2_000_000]


def tar_at_far(ea, eb):
    """ea: gallery-side embeddings (clean), eb: probe-side (clean or degraded)."""
    ea, eb = unit(ea), unit(eb)
    g = (ea[gen[:, 0]] * eb[gen[:, 1]]).sum(1)
    i = np.concatenate([(ea[imp[s:s + 200000, 0]] * eb[imp[s:s + 200000, 1]]).sum(1) for s in range(0, len(imp), 200000)])
    res = {}
    for far in (1e-3, 1e-4, 1e-5):
        t = float(np.quantile(i, 1 - far))
        res[f"far{far:g}"] = {"threshold": round(t, 4), "tar": round(float((g >= t).mean()), 4)}
    return res


def open_set(clean, probe):
    """Enrol 3 clean images of people with >= 5 images; probes: their other images (probe variant)
    plus every image of 1,500 never-enrolled people. Template = mean of the 3 unit vectors."""
    c, p = unit(clean), unit(probe)
    enrolled = [n for n, idx in by_id.items() if len(idx) >= 5]
    others = [n for n, idx in by_id.items() if len(idx) < 5]
    rng2 = np.random.default_rng(5)
    strangers = set(rng2.choice(others, 1500, replace=False))
    templates, owners, probes, truth = [], [], [], []
    for k, n in enumerate(enrolled):
        idx = list(rng2.permutation(by_id[n]))
        t = c[idx[:3]].mean(0)
        templates.append(t / np.linalg.norm(t))
        owners.append(n)
        probes += idx[3:]
        truth += [k] * len(idx[3:])
    for n in strangers:
        probes += by_id[n]
        truth += [-1] * len(by_id[n])
    T = np.stack(templates)
    S = p[probes] @ T.T
    best = S.argmax(1)
    top = S.max(1)
    second = np.sort(S, 1)[:, -2]
    truth = np.array(truth)
    res = {"enrolled_people": len(enrolled), "known_probes": int((truth >= 0).sum()), "stranger_probes": int((truth < 0).sum())}
    for margin in (0.0, 0.05):
        for target in (1e-3, 1e-4):
            for t in np.linspace(0.1, 0.9, 801):
                named = (top >= t) & (top - second >= margin)
                wrong = named & (best != truth)
                if wrong.mean() <= target:
                    res[f"margin{margin}_wrong<={target:g}"] = {
                        "threshold": round(float(t), 3),
                        "correct_name_rate_known": round(float((named & (best == truth))[truth >= 0].mean()), 4),
                        "wrong_names": int(wrong.sum()),
                        "strangers_named": int((named & (truth < 0)).sum()),
                    }
                    break
    return res


report = {"aligned_images": len(crops)}
for tag, fn in (("sface", embed_sface), ("adaface", embed_ada)):
    clean = embeddings(tag, None, fn, "clean")
    r = {"lfw_10fold": lfw_accuracy(clean), "verification_clean": tar_at_far(clean, clean), "open_set_clean": open_set(clean, clean)}
    for w in ("40", "28"):
        d = embeddings(tag, None, fn, w)
        r[f"verification_probe{w}px"] = tar_at_far(clean, d)
        r[f"open_set_probe{w}px"] = open_set(clean, d)
    report[tag] = r
    json.dump(report, open(os.path.join(out, "face-bench.json"), "w"), indent=1)
print(json.dumps(report, indent=1))

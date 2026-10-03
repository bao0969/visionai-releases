"""Knife and phone operating points on OD-WeaponDetection (Sohas + Knife_detection).

Reads the JSONL from training/handheld_objects_extract.py. Box metrics match one
prediction per ground-truth box at IoU >= the given threshold (default 0.5);
"FP-image rate" is the share of images without the class that still produce a
box, broken down by what those images do contain (the confusers).
"""
import collections
import json
import sys

rows = [json.loads(line) for line in open(sys.argv[1], encoding='utf-8')]
IOU = float(sys.argv[2]) if len(sys.argv) > 2 else 0.5


def iou(a, b):
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0.0


def overlap_smaller(a, b):
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    s = min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]))
    return inter / s if s > 0 else 0.0


def match(gts, dets):
    used = set()
    tp = 0
    for g in gts:
        best, bi = IOU, -1
        for i, d in enumerate(dets):
            if i in used:
                continue
            v = iou(g, d[0])
            if v >= best:
                best, bi = v, i
        if bi >= 0:
            used.add(bi)
            tp += 1
    return tp, len(dets) - len(used), len(gts) - tp


def sweep(split_rows, key, gt_cls, thresholds, extra_filter=None):
    print(f'\n{key} vs GT "{gt_cls}" — box IoU>={IOU}')
    print('thr   P      R      F1    | img-recall | FP-image rate by contents')
    for t in thresholds:
        TP = FP = FN = 0
        pos_img = pos_hit = 0
        neg = collections.Counter()
        neg_hit = collections.Counter()
        for r in split_rows:
            dets = [d for d in r[key] if d[1] >= t]
            if extra_filter:
                dets = extra_filter(r, dets)
            gts = [g['box'] for g in r['gt'] if g['cls'] == gt_cls]
            tp, fp, fn = match(gts, dets)
            TP += tp; FP += fp; FN += fn
            if gts:
                pos_img += 1
                pos_hit += tp > 0
            else:
                contents = sorted({g['cls'] for g in r['gt']}) or ['none']
                label = '+'.join(contents)
                neg[label] += 1
                neg_hit[label] += bool(dets)
        p = TP / (TP + FP) if TP + FP else 0
        rc = TP / (TP + FN) if TP + FN else 0
        f1 = 2 * p * rc / (p + rc) if p + rc else 0
        negs = ' '.join(f'{k}:{neg_hit[k]}/{neg[k]}' for k in sorted(neg, key=lambda k: -neg[k])[:6])
        tot_neg = sum(neg.values())
        print(f'{t:.2f}  {p:.3f}  {rc:.3f}  {f1:.3f} | {pos_hit}/{pos_img} {pos_hit / max(1, pos_img):.3f} | '
              f'all {sum(neg_hit.values())}/{tot_neg} ({sum(neg_hit.values()) / max(1, tot_neg):.3f}) {negs}')


for split in ('sohas-train', 'sohas-test', 'knife_detection'):
    subset = [r for r in rows if r['split'] == split]
    if not subset:
        continue
    counts = collections.Counter(g['cls'] for r in subset for g in r['gt'])
    print(f'\n######## {split}: {len(subset)} images, GT {dict(counts)}')
    sweep(subset, 'knife', 'knife', [0.25, 0.30, 0.35, 0.40, 0.45, 0.50, 0.55, 0.60, 0.70])
    if split != 'knife_detection':
        sweep(subset, 'phone', 'smartphone', [0.10, 0.15, 0.22, 0.30, 0.40, 0.50])

        # Would suppressing a knife box that sits on a COCO phone box help?
        def phone_veto(min_phone, min_overlap):
            def f(r, dets):
                phones = [p for p in r['phone'] if p[1] >= min_phone]
                return [d for d in dets if not any(overlap_smaller(d[0], p[0]) >= min_overlap and p[1] > d[1] for p in phones)]
            return f
        for mp in (0.22, 0.40):
            print(f'\n-- knife @0.45 with phone veto (phone>={mp}, overlap>=0.5, phone score > knife score)')
            sweep(subset, 'knife', 'knife', [0.45], phone_veto(mp, 0.5))

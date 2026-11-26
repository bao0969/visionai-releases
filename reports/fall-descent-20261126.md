# Controlled descent vs fall: trajectory features on licensed data — 2026-11-26

Asked by Codex/Bao: test trajectory features that separate a controlled
lowering (sitting, crouching, lying down on purpose) from a fall, on validation
data with a suitable licence, and report by class. WanFall (`ee47bb1f`, CC BY-NC,
Codex's test-only stress set) was **not read**. No model goes to `main`.
Branch `claude/optimistic-pascal-e6fk3v`.

## Data

- **figshare 28596332** "Video-Based Fall Detection Dataset with 2017
  Activities from 29 Subjects", **CC BY 4.0**: about 1.9 s clips cut around the
  action, 4 orientations (F/L/B/R). It has 997 falls (ACT1–11, ACT12 once).
  The controlled descents were identified from contact sheets, because the
  dataset ships no activity names: ACT16 sit down on a stool (76), ACT18 pick
  up an object (80), ACT19 crouch to the floor (75), and ACT20 "get up from the
  floor" reversed in time (70). The reversed clips are synthetic and reported
  separately. There is **no lying-down activity** in this set.
- **External, licensed, never trained on:** CAUCAFall (CC BY 4.0; 5 fall classes
  and sit down, kneel, pick up, hop, walk; 10 each) and GMDCSA-24 (77 falls and
  the 10 bed lie-downs). Both at 10 Hz poses.
- `training/ingest_figshare29.py`, `training/experiments/fall_descent_20261126/`.

## Features (one 2 s descent window, the largest hip drop)

Drop; peak downward speed and acceleration of hip and head; 10–90% descent
time; peak torso rotation speed and final torso angle; knee angle when the hip
is 30% down, and minimum knee angle; how far the hips leave the feet in the
first 60% of the drop (base of support); whether a wrist goes below knee height
before the hips are 70% down (support); speed peakiness; sideways/vertical
ratio; head below hip at the end.

## 1. Within figshare (5-fold, grouped by subject), threshold at <= 2% controlled descents flagged

| | AUROC | Falls kept | Controlled flagged |
|---|---:|---:|---:|
| Speed only, 10 Hz | 0.871 | 269/997 | 6/301 |
| **Trajectory, 10 Hz** | **0.982** | **852/997** | 6/301 |
| Speed only, 3 Hz (browser cadence) | 0.731 | 62/780 | 5/267 |
| Trajectory, 3 Hz | 0.970 | 592/780 | 5/267 |

By class (trajectory, 10 Hz / 3 Hz):
- Controlled descents flagged: sit down on a stool 0/76 / 1/73; pick up 1/80 / 1/66;
  crouch to the floor 4/75 / 3/66; lowering to the floor (reversed, synthetic) 1/70 / 0/62.
- Falls kept: ACT1 71/83, ACT2 85/95, ACT3 68/77, ACT4 75/84, ACT5 67/73,
  ACT6 62/76, ACT7 75/78, ACT8 70/75, ACT9 58/65, ACT10 126/143 (from a stool),
  **ACT11 94/147** (from a stool, the weakest). At 3 Hz, every class drops
  10–30 points.
- By orientation (falls kept / controlled flagged, 10 Hz): B 210/239, 3/76;
  F 180/238, 0/73; L 248/279, 0/76; R 214/241, 3/76.

## 2. Transfer to other licensed sets (figshare-trained model)

| External set | AUROC 10 Hz | AUROC 3 Hz |
|---|---:|---:|
| CAUCAFall falls vs sit down / kneel / pick up / hop / walk | 0.759 | 0.621 |
| GMDCSA-24 falls vs bed lie-downs | 0.874 | 0.847 |

Median P(fall) on CAUCAFall at 10 Hz: falls 0.89–0.97; sit down 0.06, pick up
0.07, walk 0.11, but **kneel 0.49 and hop 0.55**. The figshare threshold does
not transfer: at it, only 0–3 of 10 CAUCAFall falls per class are kept.

## 3. Added to candidate v2 on our validation split (73 falls, 325 non-fall clips, <= 2% false clips)

| Variant | Falls | False | Bed lie-down/up clips alarmed | Exercise | CAUCAFall kneel |
|---|---:|---:|---:|---:|---:|
| v2 (reproduced) | **54/73** | 6/325 | 2/7 | 3/7 | 1/4 |
| v2 + descent features (3 Hz) | 49/73 | 6/325 | 2/7 | 3/7 | 1/4 |
| v2 + descent features + figshare rows | 46/73 | 6/325 | 2/7 | 3/7 | 0/4 |
| v2, then a figshare 10 Hz descent check confirms (cut 0.1 / 0.3 / 0.5) | 50 / 49 / 49 | 6 / 5 / 3 | 2/7 at every cut | 3 / 2 / – | 1/4 |

Validation falls by class for v2 / v2+descent: CAUCAFall backwards 3/3, forward
2/2, left 2/1, right 3/2, sitting 3/3 (of 4 each); GMDCSA-24 32/28 (of 36);
Shreeya from sitting 1/1 (of 2), from standing 8/9 (of 15). The 10 Hz check
gives the two bed lie-downs P = 0.41 and floor exercise 0.77–0.93, so it cannot
remove them without losing falls first.

## Conclusion

- Trajectory features do separate **controlled lowering** from falls when
  train and test come from the same recordings (AUROC 0.98), mainly through
  head and hip speed, torso rotation, hand support and leaving the base of
  support. They need about 10 Hz poses; at the browser's ~3 Hz most of the
  signal is lost.
- They **do not** improve v2 on our validation, and they **do not** remove the
  failures that matter (bed lie-downs, floor exercise, kneeling). The licensed
  data has no deliberate lying down to learn from, and the descent cues do not
  transfer across recordings well enough (AUROC 0.62–0.87).
- Nothing here is a candidate. v2 stays as locked. Neither the current runtime
  nor v2 meets the bar (Codex's WanFall run: 6/11 and 7/11 within 3 s; 1/48 and
  6/48 false).
- What could still move it: real (licensed) recordings of people lying down on
  purpose, with poses at 10 Hz or more around a candidate event (a short
  high-rate burst in the runtime). The runtime should keep asking for
  confirmation, or use owner-drawn rest zones, before sending.

## Rerun

```bash
python -m training.ingest_figshare29
python -m training.extract_clip_poses --manifest behavior-dataset/manifests-sealed/figshare29.jsonl \
  --out datasets/prepared/pose-actions/poses-10hz-figshare29 --fps 10 --workers 4
python training/experiments/fall_descent_20261126/descent_exp.py reports/fall-descent-20261126/descent.json
VARIANT=v2|v2+desc|v2+desc+fig python training/experiments/fall_descent_20261126/v3_exp.py OUT.json
python training/experiments/fall_descent_20261126/confirm_exp.py OUT.json
```

## Follow-up: licensed data search and owner-drawn rest zones (2026-11-26)

**More licensed data with deliberate lying down: none found** on hosts this
session can reach. Searched on Zenodo, figshare and Mendeley:
- HAR Politehnica (Zenodo 23544633, CC BY 4.0, 192 people, NTU-style actions):
  sit down, squat down, staggering, but no falls and no lying down.
- HWU-USP (Zenodo 4484556, CC0): kitchen breakfast activities only.
- VIDIMU (Zenodo 15075076, CC BY 4.0): 13 rehabilitation-style daily
  activities, no lying down.
- PIFR (figshare 29344154): an algorithm file, no data.

UP-Fall stays blocked by Google Drive quotas. Its fetcher now writes its status
file atomically: a worker restart had left it half-written.

**What the GMDCSA-24 validation rooms show.** In room s3 the "sleeping" clips
are lying down on a **floor mat**, not a bed. The staged falls in s3 land on
that same mat, and in room s4 some falls end on the bed. Location therefore
cannot separate falls from lying down in these recordings, any more than end
posture can.

**Rest zones, measured** (`rest_zone_exp.py`). Zones were drawn once from a still
frame per room before looking at scores: the s3 mat and the s4 bed. A v2 event
(locked) is suppressed when the person's hips or box are in the zone at the
event or up to 1 s later.

| GMDCSA-24 validation | v2 events | Suppressed by the zone |
|---|---:|---:|
| s3 falls (21) | 19 | **11** |
| s4 falls (15) | 13 | **6** |
| s3 + s4 lie-down/up (7) | 2 | 2 |
| s3 + s4 floor exercise (7) | 3 | 3 |
| other ADL (28) | 0 | – |

Zones remove every false alarm here, but also 17 of the 32 falls caught,
because the staged falls land where people rest. In a home this trade-off
depends on the room: a zone on a bed or sofa removes little real risk, while a
zone on an exercise mat or a floor area does. A public data set cannot measure
it. It needs the owner's own camera. A safe way for the product (Codex):
events inside a rest zone are **downgraded to "check" and kept in history**,
never silently dropped, and the share of such events is reported per camera
before anyone decides to silence them.

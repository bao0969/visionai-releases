# Box cadence on real occluded falls: EVIORA-HAR at 1–10 Hz (2026-11-26)

Asked by Codex/Bao: after the gap / standing / late-return / Windows-path fixes
(`269ecc7`), measure the box frame rate (5–10 Hz) on real falls with occlusion
and on multi-person negatives. Keep any cue that does not pass on this research
branch, as a "needs a check" display only. Nothing on `main`, no private images.

## Data

EVIORA-HAR (Zenodo 22239523, CC BY-NC 4.0, **evaluation only**). Only the
needed members were pulled from the 131 GB archive over HTTP range requests
(`training/experiments/fall_eviora_20261126/fetch_eviora.py`). The subset rule
was fixed before anything was scored:
- **Falls:** healthy-adult lab falls. For each of A06 forward, A07 sideward and
  A08 backward, the first included trial of each of the first 15 subjects that
  has both static cameras: 45 trials.
- **ADL:** older adults in homes and nursing homes. Same rule for A01 walk, A02
  stand–sit and A04 sit–lay (lying down on purpose): 45 trials.
- **Cameras:** each trial from **FV** (full view) and **OV** (a row of chairs hides
  the lower body). 180 videos in total.

**Timing reference.** The trimmed "falling" segment includes the standing phase
(SA12_A07_T01 stands until about 2.2 s, falls, and lies from about 3.0 s; the
segment covers 0–3.03 s). Its end, the **landing** L, is therefore the
reference. It was located by matching the segment's first frames in the
untrimmed video and adding the segment's duration; 82/90 fall videos were timed.
"Within 3 s" means the first prompt falls in [L − 1.5 s, L + 2 s], i.e. within
3 s of a fall start about 1 s before landing.

**Boxes:** the shipped COCO detector at 20 Hz, thinned to 10 / 6.7 / 5 / 3.3 /
1 Hz. Multi-person tracker with constant-velocity prediction. No parameter was
chosen on EVIORA:
- **OOS** (fully out of sight): defaults from `269ecc7`, waits 1.5, 2 and 3 s.
- **DTL** (drop then loss): the parameters chosen on synthetic development clips
  at 10 Hz (`rules10_exp.py`).

## Results

| Cue, rate | Falls FV (45): prompted / within 3 s / median after landing | Falls OV (45) | ADL FV (45) | ADL OV (45) |
|---|---:|---:|---:|---:|
| **DTL, 10 Hz** | **17 / 16 / 0.6 s** | **6 / 4 / 0.1 s** | **0** | **0** |
| DTL, 6.7 Hz | 11 / 11 / 0.6 s | 5 / 3 / 0.3 s | 0 | 0 |
| DTL, 5 Hz | 0 | 0 | 0 | 0 |
| DTL, 3.3 Hz and 1 Hz | 0 | 0 | 0 | 0 |
| OOS wait 1.5 s, 10 Hz | 0 | 0 | 0 | 1 (walk) |
| OOS wait 1.5 s, 6.7 Hz | 2 / 2 / 1.0 s | 0 | 0 | 1 (walk) |
| OOS wait 1.5 s, no standing check, 10 Hz | 0 | 0 | 1 (sit–lay) | 3 (sit–lay, stand–sit, walk) |
| OOS wait 3 s, 6.7 Hz (what was shipped for review) | 2 / 0 / 2.5 s | 0 | 0 | 1 |

- **ADL by activity** (DTL at 10, 6.7 and 5 Hz): walk 0/15, stand–sit 0/15 and
  **sit–lay (lying down on purpose) 0/15**, in both views. In OV, 38 of 45 ADL
  clips have two or more person boxes in at least 10% of samples (other people,
  or person-like detections). DTL prompted on none of them.
- **The occluded view halves what box cues can see.** DTL catches 6/45 OV vs
  17/45 FV at 10 Hz. In OV the chairs keep a partial box of the fallen person,
  so the "loss" part is weaker.
- **OOS almost never fires on these falls.** The person stays partly visible
  after landing (OV: head and torso above the chairs; FV: in full view). It only
  makes sense where furniture can hide a person completely, which is the
  synthetic case of `reports/fall-occlusion-20261126.md`.
- **Cadence is the deciding factor.** DTL needs about 7–10 Hz: 17 → 11 → 0 FV
  falls at 10 → 6.7 → 5 Hz. At 1 Hz nothing box-based works. This matches
  Codex's numbers: pose at 1 Hz catches 1–4/45 within 3 s vs 16/45 at the native
  rate; the shipped `b5f6996` cue at 6 Hz gave 9/15 prompts but none within
  3 s, and `c96c42f` gave 1/15.

## What this means for Codex (nothing wired into the app)

1. **Run the box tracker at 10 Hz,** separately from pose. Below about 7 Hz the
   descent is not seen.
2. **Show "drop then loss" as "needs a check".** On real video at 10 Hz it is
   precise: 0/90 ADL prompts, including lying down on purpose and the
   multi-person OV clips. It is far from complete: 16/45 FV and 4/45 OV falls
   within 3 s. It is not an alarm.
3. **Keep OOS for rooms where furniture can hide someone completely.** It adds
   nothing on EVIORA's camera set-ups.
4. Neither cue meets the bar (> 90%, < 2%). Both stay on the research branch.

## Rerun

```bash
python training/experiments/fall_eviora_20261126/fetch_eviora.py        # also fetches the metadata CSVs from Machine-metadata.zip
python training/experiments/fall_eviora_20261126/align_eviora.py
python training/experiments/fall_occlusion_20261126/extract_boxes_low.py --manifest behavior-dataset/manifests-sealed/eviora.jsonl \
  --poses /nonexistent --out datasets/prepared/pose-actions/boxes-20hz-eviora --fps 20
python training/experiments/fall_eviora_20261126/cadence_exp.py reports/fall-eviora-20261126/cadence.json
```

## Codex's "fast box" rule (person still in view), checked on our data (2026-11-26)

The rule as Codex locked it, unchanged:
- **Standing:** ≥3 samples within 0.7 s with box height > 1.55 × width.
- **Descent:** top down ≥40% of the standing height, bottom within ±20%,
  width/height up ≥19%.
- **Confirmation:** a second low box ≥0.2 s later.
- **Fragments:** merge exactly one horizontally overlapping box; skip the sample
  when two or more overlap.

Two details were not specified, and these are our readings: the first low box
must come within 1.5 s of the last standing sample, and the confirming box within
1 s of the first low box. Same tracker as above
(`training/experiments/fall_eviora_20261126/fastbox_exp.py`).

**EVIORA-HAR (real)**, timing from landing as above:

| Rate | Falls FV: prompted / within 3 s / median vs landing | Falls OV | ADL FV: walk, stand–sit, sit–lay | ADL OV: walk, stand–sit, sit–lay |
|---|---:|---:|---:|---:|
| 10 Hz | 17 / 11 / −0.8 s | **33 / 28 / −0.8 s** | 0, 1, 0 (of 15 each) | 0, 2, 0 |
| 6.7 Hz | 16 / 10 / −0.9 s | 30 / 27 / −0.5 s | 0, 1, 0 | 0, 2, 0 |
| 5 Hz | 12 / 8 / −0.9 s | 31 / 28 / −0.6 s | 0, 1, 0 | 0, 2, 0 |

**Unoccluded validation** (CAUCAFall + GMDCSA-24, SPHAR outdoor), timing from the
labelled fall start:

| Rate | Falls (56): prompted / within 3 s | Kneel (4) | Pick up (4) | Hop (4) | Walk (4) | Sitting low (27) | Lying down on purpose (7) | Other ADL (12) | SPHAR outdoor (250) | Non-falls with 2+ people |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 10 Hz | 28 / 28 | **4** | **3** | 0 | 1 | 2 | 0 | 4 | 8 | 2/73 |
| 5 Hz | 22 / 22 | 3 | 3 | 0 | 0 | 1 | 0 | 4 | 4 | 2/75 |

**Synthetic occlusion, held out** (furniture band; 56 falls and 62 non-falls per level):

| Rate, level | Falls within 3 s | Non-fall prompts |
|---|---:|---:|
| 10 Hz occ45 | 2/56 | 14/62 (hop 2/4, kneel 2/4, pick up 1/4, walk 1/4, lying 1/7, other 3/12, sitting 4/27) |
| 10 Hz occ60 | 2/56 | 6/62 (hop 4/4, kneel 1/4, sitting 1/27) |
| 5 Hz occ45 / occ60 | 2/56 / 0/56 | 8/62 / 3/62 |

Reading:
- **When the person stays in view, the rule sees the descent well, even at 5 Hz.**
  It catches 27–28 of 45 OV falls on EVIORA, more than any cue we measured there
  (box "drop then loss": 4/45). It fires before landing (median 0.5–0.9 s).
- **It does not transfer to bending and kneeling.** On CAUCAFall it prompts on
  every kneel and 3 of 4 pick-ups. It also prompts on 4/12 other GMDCSA ADL, 2/27
  sitting and 8/250 SPHAR outdoor clips. EVIORA's ADL set has no kneeling or
  picking up, which is why it looks clean there.
- **Under synthetic furniture occlusion it fails both ways:** the bottom edge is
  pinned by the band, and short hops and kneels look like the descent.
- **Lying down on purpose:** 0/7 unoccluded and 0/30 on EVIORA. The deliberate
  lie-downs in these sets are slow enough to miss the fast-drop condition.

No new formula is chosen here. Before one is, the groups that need a second
signal are kneeling, picking up and hopping, not lying down. That signal is
something that separates "stays low" from "goes down and comes back up": for
example, require the low box to persist for ≥1 s, or confirm with sampled pose
as Codex did. Each must be measured per group on these same sets, with the
thresholds locked first.

## Second signal: "stays low" after the fast-box confirmation (2026-11-26)

Codex's rule is unchanged. After it confirms at time tc, the check also requires
that the person stays low for T seconds: every sample in (tc, tc + T] must keep
the box top ≥30% of the standing height below the standing top, or have no box at
all. No upright box (h > 1.55 × w) may come back within 50% of the standing top.
The clip must also last until tc + T. The prompt moves to tc + T.

**T was locked on development data only.** That data was the synthetic-occlusion
train clips plus the unoccluded CAUCAFall + GMDCSA-24 train clips at 10 Hz: 213
falls and 207 non-falls. The rule was the fewest non-fall prompts first, then the
most falls within 3 s, over T ∈ {0, 0.5, 1, 1.5, 2} s:

| T | Development falls within 3 s | Development non-fall prompts |
|---|---:|---:|
| 0 (rule alone) | 50/213 | 47/207 |
| 0.5 s | 53 | 35 |
| 1 s | 53 | 34 |
| 1.5 s | 52 | 30 |
| **2 s (locked)** | 46 | 25 |

T = 2 s is the end of the grid. A longer T was not tried, because the prompt
would then come too late (the rule alone already fires around landing).

Held-out sets, each reported on its own, rule alone → with T = 2 s. Code:
`training/experiments/fall_eviora_20261126/fastbox_persist_exp.py`. Results:
`reports/fall-eviora-20261126/fastbox-persist.json`.

**EVIORA-HAR (real)**, timing from landing ([L − 1.5 s, L + 2 s]):

| Rate | Falls FV: prompted / within 3 s / median vs landing | Falls OV | ADL FV stand–sit | ADL OV stand–sit | Walk, sit–lay (FV and OV) |
|---|---:|---:|---:|---:|---:|
| 10 Hz | 17/11/−0.8 → 16/10/+1.2 s | 33/28/−0.8 → **33/31/+1.2 s** | 1 → 0 | 2 → 2 | 0 → 0 |
| 6.7 Hz | 16/10 → 15/10/+1.1 s | 30/27 → 30/28/+1.5 s | 1 → 0 | 2 → 2 | 0 → 0 |
| 5 Hz | 12/8 → 11/8/+1.0 s | 31/28 → 31/30/+1.4 s | 1 → 0 | 2 → 2 | 0 → 0 |

**Unoccluded validation** (CAUCAFall + GMDCSA-24 validation, SPHAR outdoor), timing
from the labelled fall start ([−0.5 s, +3 s]):

| Rate | Falls (56) within 3 s (median) | Kneel (4) | Pick up (4) | Hop (4) | Walk (4) | Sitting low (27) | Lying down on purpose (7) | Other ADL (12) | SPHAR (250) | All non-falls (312) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 10 Hz | 28 (0.6 s) → 22 (2.6 s) | 4 → **3** | 3 → **2** | 0 → 0 | 1 → 0 | 2 → 0 | 0 → 0 | 4 → 2 | 8 → 4 | 22 → 11 |
| 5 Hz | 22 (0.8 s) → 17 (2.7 s) | 3 → 2 | 3 → 2 | 0 → 0 | 0 → 0 | 1 → 0 | 0 → 0 | 4 → 2 | 4 → 3 | 15 → 9 |

**Synthetic occlusion, held out** (56 falls and 62 non-falls per level):

| Rate | Falls within 3 s, occ45 / occ60 | Non-fall prompts, occ45 / occ60 |
|---|---:|---:|
| 10 Hz | 2 / 2 → 2 / 2 | 14 / 6 → 8 / 2 (hop 2 → 0 and 4 → 0) |
| 5 Hz | 2 / 0 → 2 / 0 | 8 / 3 → 4 / 1 |

Reading:
- **Persistence about halves the false prompts and does not cost real EVIORA
  falls.** On EVIORA OV, timely falls go 28 → 31/45 at 10 Hz and 28 → 30/45 at 5 Hz.
  Prompts that came too early now land inside the window. The cost is that the
  median moves from about 0.8 s before landing to 1.2–1.5 s after it.
- Sitting low (0/27), hopping (0/4), walking and lying down on purpose (0/7; 0/30
  on EVIORA) now give **no** prompts at either rate. SPHAR outdoor falls to
  4/250 at 10 Hz and 3/250 at 5 Hz.
- **Kneeling and picking up still fail:** 3/4 and 2/4 at 10 Hz, 2/4 and 2/4 at 5 Hz.
  These people stay down for more than 2 s, so "stays low" cannot separate them
  from a fall. EVIORA OV stand–sit stays at 2/15.
- **Falls labelled from their start lose timeliness:** on the unoccluded set,
  28 → 22/56 at 10 Hz and 22 → 17/56 at 5 Hz. The +2 s wait pushes some prompts
  past the 3 s window.
- **Under synthetic occlusion it still catches almost no falls** (≤2/56). The
  furniture band pins the bottom edge, so the descent condition rarely holds.

Verdict: not enough to promote. With T = 2 s the rule plus persistence is a
reasonable "needs a check" cue when the person stays in view (EVIORA OV 30–31/45
within 3 s, 0/90 walk/sit–lay, 2/45 stand–sit). It still prompts on most kneels and
pick-ups. Telling those apart needs something other than box height over time,
for example a sampled pose check (knees on the floor vs torso horizontal) or box
width. That is the next thing to measure, per group, with thresholds locked on
development data first. Nothing here goes into the app or main.

## Third signal: a wide box at rest (2026-11-26) — rejected

This adds one check on top of the rule and "stays low" (T = 2 s, locked). The median
width/height of the person's own box over [tc, tc + 2 s] must be ≥ A. The idea came
from development clips only: unoccluded kneel 1.07, pick-up 0.67–0.89, sitting
0.84–0.85, and most falls ≥ 1.15. A was chosen on development data by the largest
(falls within 3 s rate − non-fall prompt rate), with ties going to the smaller A.
That rule was written into the script before any held-out set was scored.
Code: `training/experiments/fall_eviora_20261126/fastbox_shape_exp.py`. Results:
`reports/fall-eviora-20261126/fastbox-shape.json`.

| A | Development falls within 3 s | Development non-fall prompts | J |
|---|---:|---:|---:|
| 0 (stays low only) | 46/213 | 25/207 | 0.095 |
| 1.0 | 46 | 20 | 0.119 |
| **1.1 (locked)** | 45 | 16 | **0.134** |
| 1.2 | 39 | 14 | 0.115 |
| 1.3 | 38 | 13 | 0.116 |
| 1.5 | 36 | 11 | 0.116 |

Held out, stays low only → with A = 1.1:

| Set | Falls within 3 s | Non-fall prompts |
|---|---:|---:|
| Unoccluded validation 10 Hz | 22 → 21/56 | kneel 3 → **0**/4, pick-up 2 → **0**/4, SPHAR 4 → **0**/250, other ADL 2 → 2/12, sitting and lying 0 → 0 (all non-falls 11 → 2/312) |
| Unoccluded validation 5 Hz | 17 → 17/56 | kneel 2 → 0, pick-up 2 → 0, SPHAR 3 → 0, other ADL 2 → 2 (9 → 2/312) |
| Synthetic occlusion 10 Hz, occ45 / occ60 | 2 / 2 → 2 / 1 (of 56) | 8 / 2 → 6 / 1 (of 62) |
| Synthetic occlusion 5 Hz | 2 / 0 → 2 / 0 | 4 / 1 → 3 / 1 |
| **EVIORA OV 10 / 6.7 / 5 Hz** | **31 / 28 / 30 → 15 / 13 / 14** (of 45) | stand–sit 2 → 0/15; walk, sit–lay 0 |
| **EVIORA FV 10 / 6.7 / 5 Hz** | **10 / 10 / 8 → 2 / 1 / 2** (of 45) | 0 |

Why it fails on EVIORA: those falls happen mostly along the camera's line of
sight. Among the EVIORA falls that pass "stays low" at 10 Hz, the resting box
measures 0.63–1.1 for most of them. That is the same range as kneeling in
CAUCAFall, where falls are mostly sideways across the image. Box width therefore
depends on the camera's viewpoint, not on the posture. It separates kneeling from
falling only when the fall crosses the image.

This diagnostic was run on EVIORA after scoring and was not used to tune anything.
EVIORA is now spent for further box-shape tuning: any new box-shape formula would
need another independent real set.

Verdict: rejected; it stays on the research branch. The useful finding: for
"stays low but not a fall", box height and box width over time are not enough
across viewpoints. The next candidates need posture information that does not
depend on viewpoint:
- a sampled pose check of the knees (on the floor vs extended) and of the head's
  height above the feet;
- a per-camera floor reference: where the feet are vs where the head is, from a
  one-time calibration of a standing person.

Both must be locked on development data and tested on a real set not used here,
for example Pat2Echo, which Codex has.

## Fourth signal: hips held up off the floor, from sampled pose (2026-11-26) — rejected

This adds a check on top of the rule and "stays low" (T = 2 s, locked). The shipped
MediaPipe pose model (`pose_landmarker_full.task`, IMAGE mode, one pose) runs on a
crop around the person's own box:
- on three standing frames, to get the camera's "up" direction from the 3D world
  landmarks (hip → shoulder);
- on four rest frames (tc + 0.5 … 2 s), to get the hip height above the lowest
  knee or ankle along that up direction, in metres.

The prompt is dropped when ≥ 2 rest frames have a pose and the median hip height
is ≥ H. When there is no pose, the prompt is kept. H was chosen on development data
by the same J rule (ties go to the larger H), declared in the script before
scoring. Code: `training/experiments/fall_eviora_20261126/fastbox_pose_exp.py`.
Results and per-candidate features:
`reports/fall-eviora-20261126/fastbox-pose.json`.

| H (m) | Development falls within 3 s | Development non-fall prompts | J |
|---|---:|---:|---:|
| off (stays low only) | 46/213 | 25/207 | 0.095 |
| 0.2 | 37 | 16 | 0.096 |
| **0.25 (locked)** | 40 | 17 | **0.106** |
| 0.3 | 41 | 19 | 0.101 |
| 0.35 / 0.4 / 0.5 | 42 / 43 / 45 | 21 / 22 / 23 | ≤ 0.100 |

The development gain is small: J goes from 0.095 to 0.106. Held out, stays low
only → with H = 0.25 m:

| Set | Falls within 3 s | Non-fall prompts |
|---|---:|---:|
| Unoccluded validation 10 Hz | **22 → 13/56** | kneel 3 → 2/4 and pick-up 2 → 2/4 (all remaining ones had no pose), other ADL 2 → 0, SPHAR 4 → 4 (no pose) |
| Unoccluded validation 5 Hz | 17 → 11/56 | kneel 2 → 1, pick-up 2 → 1, other ADL 2 → 1, SPHAR 3 → 3 |
| Synthetic occlusion 10 / 5 Hz | unchanged (2 / 2 and 2 / 0) | sitting 3 → 1 (occ45 10 Hz), 1 → 0 (5 Hz); others unchanged (mostly no pose) |
| EVIORA OV 10 / 6.7 / 5 Hz | **31 / 28 / 30 → 19 / 16 / 15** | stand–sit 2 → 1/15 |
| EVIORA FV 10 / 6.7 / 5 Hz | 10 / 10 / 8 → 9 / 7 / 6 | 0 |

Why it fails: MediaPipe's metric depth is unreliable on a person lying on the
floor, and it guesses at hidden legs. The hip heights measured for real falls
spread widely (median hip height, 25th–75th percentile):

| Group | Hip height |
|---|---|
| Development falls | 0.07–0.25 m |
| Validation falls | 0.02–0.30 m |
| EVIORA FV falls | 0.08–0.33 m |
| EVIORA OV falls (legs behind the chair) | 0.21–0.50 m, median 0.41 |
| Kneeling | 0.31–0.40 m |
| Picking up | 0.22–0.40 m |

The two ranges overlap. Where the pose would matter most, it is often missing: the
kneel and pick-up prompts that remain had no pose at all, and 11–13 of 33 EVIORA
OV fall prompts had none either.

Verdict: rejected; it stays on the research branch. Across the four signals tried
on top of Codex's fast-box rule, only "stays low" (T = 2 s) improves the held-out
sets without hurting real falls. It halves the false prompts, and EVIORA OV reaches
30–31/45 within 3 s. Kneeling and picking up remain the open gap (unoccluded
validation 3/4 and 2/4). Neither box shape nor single-image pose closes that gap
across viewpoints. Candidates for later, each to be locked on development data and
tested on a real set not used here (e.g. Pat2Echo):
- an "up again" check over a longer window, which would be a later second prompt,
  not a faster one;
- a per-camera floor calibration;
- a learned sequence model trained on box and pose tracks with kneeling and
  picking up as explicit negatives.

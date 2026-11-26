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

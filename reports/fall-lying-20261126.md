# Separating deliberate lying down from falls — validation work, 2026-11-26

Follow-up to `reports/fall-box-20261126.md`, where candidate v2 caught 59/60
UB-SuitFall falls but alarmed on all 6 deliberate lying-down recordings.
Everything here was chosen on train/validation only. UB-SuitFall is already
opened: it is quoted once at the end as **not clean**, and nothing was tuned on it.
Branch `claude/optimistic-pascal-e6fk3v`; nothing in `main`, the runtime or production.

## Data available for lying down (the core problem)

| Source | Lie-down transitions | Usable for training |
|---|---:|---|
| GMDCSA-24 "sleeping" (bed) | 6 train, 4 validation | yes (MIT / CC BY 4.0) |
| Figshare "Video-Based Fall Detection Dataset, 2017 activities, 29 subjects" (CC BY 4.0) | **0** — its 13 ADLs are walking, running, stool sit/stand, picking up, squatting, getting up from the floor, waving, stepping on a stool; clips are ~1.9 s, shorter than the 3 s window | downloaded, not used |
| UP-Fall (activity 11 "laying", 17 subjects, 2 cameras) | about 100 recordings | data licence not stated (code is MIT) → evaluation only; candidate for the next clean test |
| UB-SuitFall lying down | 6 (one person, on a floor mat) | CC BY-NC-SA, already opened |

Ten lie-down clips in train + validation is far too few for a model to learn
the distinction, and validation can only show 0–4 of 4 clips.

## What was tried (validation: 73 falls, 325 non-fall clips, <= 2% false clips)

| Variant | Falls caught | Validation lie-downs alarmed | False clips |
|---|---:|---:|---:|
| v2 as locked (baseline) | 54/73 (54 within 3 s) | 2/4 | 6/325 |
| Retrain + "descent" features (floor gap, bottom rise, descent time, plateau, width growth) | 50/73 | 2/4 | 6/325 |
| Retrain + fall clips slowed x3 as non-fall | 48/73 | 1/4 | 6/325 |
| Both | 50/73 | 1/4 | 6/325 |
| **v2 model unchanged + raised-surface veto, threshold re-locked** | **55/73 (55 within 3 s, 0 early)** | **1/4** | 6/325 |

Retraining did not help: the gradient-boosting model memorises the 6 training
lie-downs, and slowed falls cost real falls.

The two features do separate *lying on a bed* from falls. At the first window
after the body goes down (train + validation, 108 falls vs 8 lie-downs):

| Feature (standing heights) | Falls p10 / median / p90 | Bed lie-downs min – max |
|---|---|---|
| floor gap: highest body point above the standing feet line | 0.19 / 0.33 / 0.59 | 0.56 – 0.73 |
| bottom rise: lowest body point above that line | −0.21 / −0.01 / 0.17 | 0.19 – 0.48 |

**Raised-surface veto** (`training/experiments/fall_lying_20261126/raised_veto.py`):
a window cannot raise a fall event when floor gap >= **0.48** and bottom rise
>= **0.29**. A and B were chosen from train window features only (covers 78%
of train lie-down windows and 1.7% of train fall windows). When the detector
loses the person, their last box is carried for up to 3 s, as the live tracker
does. The P threshold was then re-locked to **0.8292** at <= 2% validation false
clips (was 0.8809).

Still alarmed with the veto: `gmdcsa24.s3.adl.08` (the clip starts with the
person already sitting on the bed, so there is no standing reference), floor
exercise (`s3.adl.06`, `s4.adl.05`, `s4.adl.06`), a CAUCAFall kneel, and one
SPHAR carrying clip that enters at the lower threshold.

## UB-SuitFall — NOT CLEAN, information only

| | Falls | Within 3 s | Lying down alarmed | Other ADL alarmed |
|---|---:|---:|---:|---:|
| v2 locked | 59/60 | 55 | 6/6 | 0/42 |
| v2 + veto (re-locked) | 59/60 | 54 | 6/6 | 0/42 |

The veto costs no UB fall but does not touch the UB lying-down recordings:
there the subject lies and rolls on a mat **on the floor** for 60 s, so the body
does end at floor level. The veto handles beds and sofas only.

## Conclusion

- Lying on a **bed or sofa**: the raised-surface veto is a small, physically
  motivated fix. On validation it is +1 fall and −1 bed false alarm, with 4 clips
  of evidence. It is worth a clean test with bed/sofa lie-downs before anyone
  relies on it.
- Lying **on the floor** on purpose (mat, exercise, children playing) cannot be
  told apart from a fall with skeleton + box at 3 Hz and the public data
  available: the end posture is the same, and the descent data needed to learn
  "controlled lowering" do not exist under a training licence.
- Practical options for Codex (product side, no new model): owner-drawn rest
  zones (bed, sofa, exercise mat) where fall events are silenced or downgraded,
  and/or a short confirmation ("still on the floor after N s, not moving
  purposefully") before sending. Each must be measured on validation before
  numbers are quoted.
- Next clean test: UP-Fall (evaluation only, about 100 "laying" recordings,
  frontal + lateral cameras), with v2 and v2+veto locked as above. Expected
  outcome there for floor lying: no improvement, by the same reasoning as UB.

## Reproduce

```bash
python -m training.fall_sealed_splits            # now also re-estimates Shreeya onsets (see e3bca2d)
VARIANT=v2|desc|stretch|desc+stretch python training/experiments/fall_lying_20261126/lying_exp.py
python training/experiments/fall_lying_20261126/raised_veto.py veto.json
python training/experiments/fall_lying_20261126/veto_ubsuitfall.py veto.json ub.json   # not clean
```

Outputs: `reports/fall-lying-20261126/`.

Data note: on 2026-11-25 regenerating the sealed manifests (to add UB-SuitFall)
dropped the estimated Shreeya onsets. This would have shrunk validation timing
to 45/56. It is fixed in `e3bca2d`, and the locked v2 validation numbers
reproduce exactly. The locked model and the UB-SuitFall result were not
affected: the model was trained before the rewrite, and UB uses its own labels.

## Before any Desktop recommendation: per view, lying false alarms, misses (added 2026-11-26)

Candidate v2 (`reports/fall-box-20261126/lock.json`), clean tests unless marked.
The bed veto is **not** recommended. On Le2i it added 3 early alarms and
1 false alarm, and it did nothing for floor lying (`reports/fall-clean2-20261126.md`).

**By camera angle / room**

| Set | View | Falls caught | Within 3 s | Non-fall alarms |
|---|---|---:|---:|---:|
| UB-SuitFall | CCTV-A frontal | 30/30 | 26/30 | 3/24 (all 3 lying down) |
| UB-SuitFall | CCTV-B lateral | 29/30 | 29/30 | 3/24 (all 3 lying down) |
| Le2i | Coffee_room_01 | 43/48 | 42 | – (no ADL) |
| Le2i | Coffee_room_02 | 11/14 | 10 | 0/8 |
| Le2i | Home_01 | 21/30 | 19 | – (no ADL), 2 early alarms |
| Le2i | Home_02 | 4/7 | 4 | 0/23 |
| Le2i | Lecture_room | 13/14 | 13 | 0/13 |
| Le2i | Office | 15/17 | 15 | 0/16 |
| HQFDS (ADL only) | Cam1–Cam5 | – | – | 1/34, 0/50, 1/42, 1/60, 1/51 |
| Validation | GMDCSA-24 / CAUCAFall / Shreeya / SPHAR+Running | 32/36, 13/20, 9/17, – | – | 5/42, 1/20, –, 0/263 |

**Deliberate lying down** (the open failure): UB-SuitFall 6/6 recordings
alarmed (3 frontal + 3 lateral, one person on a floor mat). On the 4 validation
bed lie-downs, 2 were alarmed (1 with the veto). Le2i and HQFDS have almost no
lying down, so their low false-alarm rates do **not** cover it.

**Misses and late alarms**
- UB-SuitFall: 1 missed (`S02_A04_T2`, sideward, lateral, best P 0.66); 4 late
  (all S01 frontal: knees falls `A02_T1`/`A02_T3`, backward falls `A03_T1`/`A03_T2`,
  3.4–7.9 s after the labelled start).
- Le2i: 23 missed (Coffee_room_01 ×5, Coffee_room_02 ×3, Home_01 ×9, Home_02 ×3,
  Lecture_room ×1, Office ×2; ids in `reports/fall-clean2-20261126/candidates.json`),
  2 late (`Coffee_room_01/video_6`, `Coffee_room_02/video_50`), 2 early (Home_01
  `video_19`, `video_29`, people getting up from a sofa before the fall).
- Validation: 19/73 missed (CAUCAFall 7, GMDCSA 4, Shreeya 8).

**Recommendation for Desktop:** not as a sending alert. v2 is better than the
shipped runtime on every clean set (UB 49 → 59/60, Le2i 87 → 107/130). But it
misses about 1 in 6 falls in home rooms like Le2i Home_01/Home_02, and it alarms
on every deliberate lie-down on the floor that was tested. At most, ship it
behind Codex's display-only/sensitive mode with an on-screen confirmation
("still on the floor after N s"), plus owner-drawn rest zones, and measure it
in the desktop build before any alert is sent from it.

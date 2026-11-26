# Clean test on UP-Fall — pre-registered protocol (2026-11-26)

This protocol was written and committed **before** any UP-Fall camera frame was
downloaded or run through a pose model, the detector or a candidate. Until now
only UP-Fall's sensor CSV tags were read, to learn the label format. Work stays
on branch `claude/optimistic-pascal-e6fk3v`. Nothing goes to `main`, the desktop
app or production, and no real alert is sent.

## Candidates (both frozen)

| Name | What | Lock |
|---|---|---|
| **v2** | skeleton + person-box HGB, `training/fall_box_candidate.py` | `reports/fall-box-20261126/lock.json`: model sha256 `a139af39…0a42`, threshold 0.8808565506525631 |
| **v2 + bed veto** | same model; no event while the person lies on a raised surface (floor gap >= 0.48 and bottom rise >= 0.29 standing heights, last box carried <= 3 s) | `reports/fall-lying-20261126/veto-lock.json` (sha256 `0c227219…dd3d`), threshold 0.8291603766718431 |

Validation at the locks: v2 54/73 falls (54 within 3 s), 6/325 false clips;
v2 + veto 55/73 (55 within 3 s), 6/325 false clips, 1/4 bed lie-downs alarmed.
The shipped runtime `ba9fcdb` is replayed too, as the baseline.

## Test set: UP-Fall Detection Dataset (Martínez-Villaseñor et al., Sensors 2019)

- Source: https://sites.google.com/up.edu.mx/har-up/ (per-trial Google Drive
  files). The data licence is **not stated**, so the set is used for
  **evaluation only**: never for training, thresholds or feature design. Media
  stay out of git (`datasets/external/upfall/`).
- 17 subjects, 11 activities, 3 trials, 2 RGB cameras (Camera1 frontal,
  Camera2 lateral), 640x480 frames at ~18 fps:
  falls 1 forward on hands, 2 forward on knees, 3 backward, 4 sideward,
  5 sitting on an empty chair; ADL 6 walking, 7 standing, 8 sitting,
  9 picking up an object, 10 jumping, 11 laying (deliberately lying down).
- **Unit**: one recording = one trial seen by one camera. The intended set is
  every recording (about 1,118). Drive enforces download quotas, so the
  evaluated set is whatever downloads completely within the download window.
  The set is fixed before any recording is scored, every missing recording is
  listed, and recordings are never chosen by their results. If coverage is
  partial, results are reported per activity with their counts.
- Each recording's frames are encoded once to an mp4 at the recording's own
  frame rate (frame timestamps from the file names), with no other change. Then
  the same tools as before run on it: `training/extract_clip_poses.py --fps 3`
  and `training/extract_person_boxes.py`, cadence draw 0, no mirror.
- **Fall start**: the first sample of the trial's DataSet CSV whose activity tag
  equals the fall activity (1–5), relative to the first camera frame's
  timestamp (same clock).

## Metrics (as for UB-SuitFall)

- Recall: fall recordings with any fall event. Recordings without a skeleton or
  box count as missed.
- Within 3 s: first event in [fall start − 0.5 s, fall start + 3 s]. Early:
  first event before fall start − 0.5 s.
- False alarms: ADL recordings with any fall event, overall and per activity
  (sitting and laying are the two the owner asked about).
- Reported overall and per camera, per subject and per activity.
- Goal: recall > 90% and false-alarm recordings < 2%.

## Expectation stated in advance

UP-Fall's "laying" is lying down on a mattress on the floor, so the bed veto is
**not expected** to remove those alarms (`reports/fall-lying-20261126.md`). The
veto is tested here mainly for what it costs on real falls.

## Rules

1. Model, thresholds, veto parameters and event rules above do not change after
   the first UP-Fall recording is scored. Each candidate is scored once, on the
   final downloaded set.
2. Any later idea is developed on validation, and any UP-Fall number for it is
   marked "not clean".

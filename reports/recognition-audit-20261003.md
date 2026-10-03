# Recognition audit, 2026-10-03

What was wrong in the recognition path, what each fix was measured on, and what
could not be fixed without new training data. Every number below was produced
by the production model files and, where the logic lives in TypeScript, by the
production functions themselves. None of it is a measurement on the deployment
camera; the domain of each dataset is stated next to its numbers.

## Defects fixed in code

| Commit | Defect | Effect before the fix |
|---|---|---|
| `4d47146` | Knife "two sightings" compared each ~90ms read of the knife worker's newest scan with the previous read, i.e. one scan with itself | A single false knife box stood as a confirmed knife for about a second |
| `4d47146` | Knife continuity compared a 24px-quantised box key | A knife moving with the hand restarted its run at every grid crossing; confirmations that did happen opened a new incident each time |
| `4d47146` | One missed knife scan ended the run | With a detector that finds ~56-60% of knives, a knife held for seconds could stay unconfirmed |
| `7f773bc` | Intrusion tracker numbered people on its own | "Xâm nhập · người #3" could be the person every other readout called #7; the event's confidence came from the wrong person |
| `2d05807` | One missed phone frame ended the 1.5s sitting-phone run | The COCO phone class finds ~75-80% of held phones per frame (below), so long holds could fail to confirm |
| `d2657f6`, `9233a6a` | Posture from box shape only | See "Posture" below |

## Posture: box heuristic vs. joints

Data: POLAR (eye-level stock photography, CC BY 4.0), val 7,065 images and test
7,065 images, one annotated person each. Pipeline per image: production COCO
person detector (letterbox 640, threshold 0.30, NMS, dedup), the person matched to
the annotation at IoU >= 0.5, `inferCoarsePosture()`, MediaPipe Pose Landmarker
Full on the production square crop, `classifyPosePosture()`, `fusePosture()`.
Truth: `sit` -> sitting; `stand`/`walk` -> standing; squat, run, jump, stretch,
bend-over, lying -> "other" (any "sitting" claim on them is wrong).
The rule was chosen on val and scored once on test.

Test split (sit 1,006 · stand 1,539 · other 4,195 detected people):

| | box only (before) | pose, then box (now) |
|---|---|---|
| sitting read as sitting | 64.6% | **77.9%** |
| standing read as sitting | 20.9% | **9.0%** |
| other actions read as sitting | 63.4% | **47.3%** |
| precision of "sitting" on this class mix | 17.9% | **27.0%** |
| accuracy on decided sit/stand | 78.6% | **91.0%** |
| share of sit/stand decided | 71.0% | **81.7%** |

Alternatives scored on the same data and not taken: pose alone (accuracy 97.1%
but decides only 66.6%); pose used only to veto "sitting" (sit recall 63.3%);
additionally treating `ambiguous-leg-angle`/`sides-disagree` as unknown (cuts
"other read as sitting" to 37.0% at a 2.9-point sit-recall cost on test — rejected
because a seated person seen from above may produce those reasons more often).

Browser check of the production build (`next start`, Chrome, a still frame
injected as the camera): a standing man with a raised arm, read as "Ngồi" by the
box, showed "Đứng (theo khớp xương)" in 57 of 60 half-second samples; a seated
man the box could not resolve showed "Ngồi (theo khớp xương)" 30 of 30. The pose
worker measured ~200-390ms per batch on this PC.

**Not measured:** a camera mounted high above the room. A seated person facing
such a camera can foreshorten into "thigh vertical" and be read as standing.
The dashboard line "heuristic Ngồi→pose Đứng" counts exactly these
disagreements; if it grows on a real camera, set
`NEXT_PUBLIC_VISIONAI_POSE_POSTURE=off` and redeploy.

## Knife: knife-v1 on held knives

Data: OD-WeaponDetection (University of Granada, CC BY-SA 4.0), not in knife-v1's
training data. *Sohas*: surveillance-style frames of people holding a pistol,
knife, smartphone, purse, bill or card (train 2,021 / test 394 images).
*Knife_detection*: 1,513 photographs of knife attacks/defence (median knife box
4.4% of the frame). Frames resized to 960 px wide as the dashboard does.

Pipeline check first: the same decode on knife-v1's own Open Images test split
reproduces the published benchmark (TP 60 / FP 23 / FN 51 at conf >= 0.25 vs.
62 / 33 / 49 published).

| Data (box IoU >= 0.5) | images with a knife found, at the production 0.45 | no-knife images with a false knife |
|---|---|---|
| Open Images test (knife-v1's own domain) | 48/62 at 0.25 | 8/100 at 0.25 |
| Knife_detection photos | 124/1,513 (8.2%) | — |
| Sohas train | 3/127 (2.4%) | 106/1,894 (5.6%) |
| Sohas test | 1/42 (2.4%) | 10/352 (2.8%) |

Sohas knives are small (median 0.53% of the frame), which is what a ceiling or
wall camera sees. Things tried that did **not** help:

- Running knife-v1 on upper-body crops around each detected person (the
  `app/roi.ts` geometry, 65%/80% of the body, from the working frame and from the
  native frame): 0-2 of 127 train knives; 1-2 of 42 test knives.
- The COCO detector's own `knife` class (free, already computed every frame):
  0/127 and 0/42 on Sohas, 9.6% recall on Knife_detection even at 0.10.
- Threshold changes: no threshold between 0.25 and 0.70 finds more than 6/127.

**Conclusion:** the knife alert pipeline is now correct, but the knife-v1 model
does not see knives held by people at surveillance scale. That is a training
problem, not a threshold or code problem, and it was set aside: data/training work
is paused until VPS capacity exists (AGENTS.md). Recommended next training run:
knife-v1 fine-tuned on Sohas + Knife_detection + the Simuletic CCTV set, with a
split by video/sequence (Sohas file names group frames by recording, e.g.
`ABbframe*`, `HBmframe*`; a per-frame split would leak), evaluated with
`training/evaluate_golden_cctv.py` leakage checks before any promotion.

## Phone: COCO class 67

Sohas, held smartphones (box IoU >= 0.5):

| threshold | train recall | train non-phone images with a phone box | test recall | test non-phone images with a phone box |
|---|---|---|---|---|
| **0.22 (kept)** | 76.6% | 28.9% | 79.1% | 43.4% |
| 0.30 | 73.3% | 23.6% | 77.4% | 31.9% |
| 0.40 | 70.1% | 18.8% | 71.3% | 23.7% |

Purses, cards and pistols in a hand are the main confusers. The threshold was
kept at 0.22: Sohas phones are mostly close-ups (>1% of the frame), and the few
smaller ones lost recall fastest as the threshold rose — the small phone is the
office-camera case. The per-frame miss rate is what motivated `2d05807`.

## Reproduce

```
# separate venv: mediapipe 0.10.21 needs numpy<2
python training/polar_posture_extract.py . <POLAR> test polar-test.jsonl 5
node --experimental-strip-types scripts/score-polar-posture.ts . polar-test.jsonl

python training/handheld_objects_extract.py . <OD-WeaponDetection> handheld.jsonl 4
python training/handheld_objects_score.py handheld.jsonl 0.5
```

No dataset image is committed; the datasets stay where they were downloaded.

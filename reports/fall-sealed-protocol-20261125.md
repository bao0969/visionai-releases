# Fall detection: pre-registered protocol (written before any training or test run)

Date: 2026-11-25. Starting commit: `ba9fcdb`. Goal set by the owner: fall recall
**> 90%** on an independent test that was never used to choose anything, with
false-alarm clips **< 2%** (the project's existing cap), measured with the
shipped VisionAI pipeline.

## Pipeline being measured (unchanged definition)

MediaPipe Pose Full (`public/models/pose/pose_landmarker_full.task`) at 3 Hz
(`training/extract_clip_poses.py --fps 3`), browser-cadence draw 0
(`training/prepare_action_replay.py`, seed 20261028), then the exact TypeScript
runtime (`lib/ai/action-shadow.ts` with `action-motion.ts`, confirmation and
thresholds) replayed by `scripts/evaluate-action-runtime.mjs`.

- A fall clip is **caught** when the runtime emits at least one `falling` event.
- A non-fall clip is a **false clip** when it emits any `falling` event.
- **Primary recall = caught / all fall clips**: a fall clip with no scorable
  window (no skeleton) counts as missed. Scorable-only recall is also reported.
- **False-clip rate = false clips / all non-fall clips**.

## Data and splits

Training may use only licences that allow it (CC BY / MIT). Non-commercial
sets are evaluation only.

| Source | Licence | Use |
|---|---|---|
| CAUCAFall v4 (Mendeley 7w7fccy7ky) | CC BY 4.0 | train/val by subject |
| GMDCSA-24 (GitHub) | MIT / CC BY 4.0 | train/val by subject |
| SPHAR permitted subset (UT-Int, VIRAT, MEVA) | per SPHAR table | train/val (negatives) |
| Running Posture Analysis v1 | CC BY 4.0 | train/val (negatives for falls) |
| Shreeya Tapaswi Fall-Detection-Dataset (GitHub, 59 falls) | CC BY 4.0 | train / val / **test** by recording-session group |
| UR Fall Detection, camera 0 (30 falls, 40 ADL) | CC BY-NC-SA 4.0 | **test only** |
| FALL DATABASE (Zenodo 3886586, 40 falls, 32 ADL) | research use only | **test only** |

Validation (for every model, feature, gate and threshold choice): CAUCAFall
subjects 1, 4, 6, 8; GMDCSA-24 subjects 3 and 4; the SPHAR and Running Posture
val/test splits; and the Shreeya validation groups. The earlier "test" subjects
(CAUCAFall 4, 8; GMDCSA 4) were looked at repeatedly in earlier work, so they
are validation from now on, never test.

**Sealed test**: Shreeya test groups + UR Fall camera-0 (all 70 sequences) +
FALL DATABASE (all 72 sequences). Nothing from these is trained on or used to
choose a threshold. It is evaluated once per final candidate; every run is
logged with its commit in `reports/fall-sealed-20261125/`.

Shreeya clips have no person ids or fall-time labels. Groups are recording
sessions: same date and starting posture, consecutive file times less than 120
s apart. Groups go to train/val/test 50/20/30 with a fixed seed. The same actor
may appear in more than one group; that leakage is possible and is reported,
not hidden. Shreeya fall onsets used for training windows are estimated from
the pose stream (largest downward hip velocity), never from the test groups.

## Success

Done only if, on the sealed test, primary recall > 90% **and** false-clip rate
< 2%, with per-source counts reported. Otherwise the best candidate is reported
with its numbers and the remaining gap.

## Amendment 1 (before any test evaluation, after training experiments on validation only)

- **FALL DATABASE is dropped from the sealed test.** The archive (md5
  `bc48d47217004663a00ab6ad9689d3c5`, matches Zenodo) holds only depth images and
  Kinect skeletons, no RGB video, so the VisionAI camera pipeline cannot run on
  it. The sealed test is therefore Shreeya test groups (13 falls) + UR Fall
  camera 0 (30 falls, 40 ADL). With 40 non-fall clips, "< 2% false clips" means
  zero false clips.
- **Event timing (requested by Codex).** For fall clips with a published onset
  (UR Fall per-frame labels `urfall-cam0-falls.csv`, first frame labelled 0;
  CAUCAFall first fall frame; GMDCSA-24 fall segment start; Shreeya onsets are
  estimated and reported separately) also report: the share of falls whose first
  `falling` event starts within 3 s after onset (from 0.5 s before onset, to allow
  for 3 Hz sampling), and the number of falls whose first event starts earlier
  than that (early alarms). Clip-level recall stays the primary metric.

# Public action datasets for VisionAI behaviours

Survey of 2026-10-27. These sources add to the ones in `docs/real-cctv-data-sources.md`
(FPI-Det, CAP, OTW, SPHAR, OD-WeaponDetection) and `training/sources.json` (KTH, AVA,
Open Images; NTU, Kinetics and UCF-Crime blocked). Every row is in
`training/real_cctv_sources.json`, so `python training/prepare_external_cctv.py list`
shows it with its licence gate. Nothing here was downloaded and nothing was trained.

Licences were read on the source page where it was reachable. Where a page and an
aggregator disagree, the stricter reading is recorded. Third-party re-uploads (Roboflow,
Kaggle, Hugging Face mirrors) do not change the original authors' terms.

## Which VisionAI behaviour each source serves

`behavior-dataset/` has folders for bending, calling_phone, fighting, holding_weapon,
punching, running, sitting, sitting_down, slapping, standing, standing_up, using_phone,
walking, normal and hard-negatives. All are empty.

| VisionAI behaviour | Commercial-compatible (default) | Review first | Research-only benchmark |
|---|---|---|---|
| sitting_down / standing_up | MEVA `person_sits_down` / `person_stands_up`; CAP | — | OmniFall `sit_down` / `stand_up` |
| using_phone / calling_phone | MEVA `person_texts_on_phone` / `person_talks_on_phone`; FPI-Det, CAP, OTW | — | — |
| fall | CAUCAFall (IR CCTV camera), GMDCSA-24 | — | UR Fall (ceiling Kinect), OmniFall |
| fighting / punching | SPHAR permissive `hitting` | Surveillance Camera Fight | Bus Violence, AIRTLab, RWF-2000 |
| hard negatives for fighting | MEVA `person_embraces_person`, `hand_interacts_with_person` | — | AIRTLab non-violent (hugs, high fives, claps) |
| bending / object pick-up | MEVA `person_picks_up_object`; CAUCAFall pick-up, kneel | — | — |
| abandoned / stolen object | MEVA `person_abandons_package`, `person_steals_object` | — | — |
| door entry (intrusion context) | MEVA `person_enters_through_structure`, door open/close | — | — |
| smoking (no behaviour yet) | — | Roboflow Smoking-CCTV | — |
| skeleton pretraining for ST-GCN++ | — | — | PYSKL HMDB51 / UCF101 / NTU60 pickles |

## Sources

### Commercial-compatible, enabled by default

- **MEVA** — [mevadata.org](https://mevadata.org/), CC BY 4.0. 328 h / 516 GB of real
  multi-camera facility surveillance with Kitware activity tracks; the identifiers above
  come from the annotation definitions in the
  [meva-data-repo](https://gitlab.kitware.com/meva/meva-data-repo). Video is in the public
  bucket `mevadata-public-01` (prefixes `drops-123-r13/`, `updates-r13/`, …). The most
  useful source here: elevated security viewpoint, many of VisionAI's behaviours, and
  normal people walking past as negatives. Download only the clips that the wanted
  activity annotations reference, never the whole bucket.
- **CAUCAFall** — [Mendeley Data](https://data.mendeley.com/datasets/7w7fccy7ky/4),
  CC BY 4.0. About 100 clips from one HIKVISION IR camera on a DVR: five fall directions
  and walking, hopping, picking up, sitting, kneeling. Closest to the Imou/CCTV look of any
  fall set found.
- **GMDCSA-24** — [GitHub](https://github.com/ekramalam/GMDCSA24-A-Dataset-for-Human-Fall-Detection-in-Videos),
  MIT. Already the training source of `fall_r3d18_v2`; recorded here for provenance.

### Review licence before training

- **Surveillance Camera Fight** — [GitHub](https://github.com/seymanurakti/fight-detection-surv-dataset),
  MIT repository, 300 two-second real CCTV clips (150/150). The clips are YouTube footage,
  so the MIT file does not settle the footage rights. Fine as an evaluation set; a human
  decision is needed before it trains a shipped model.
- **Smoking-CCTV-Detection** — [Roboflow Universe](https://universe.roboflow.com/smokingdata/smoking-cctv-detection-tor39),
  CC BY 4.0 on the listing, no description of where the images came from. Only a
  feasibility check; VisionAI has no smoking behaviour.

### Research-only (blocked by default, `--allow-research-only`)

- **Bus Violence** — [Zenodo 7044203](https://zenodo.org/records/7044203), 1,400 staged
  clips from two corner cameras and a fisheye, 449 MB, md5 recorded. Licence field says
  CC BY 4.0 but the description says non-commercial; treated as non-commercial.
- **AIRTLab** — [GitHub](https://github.com/airtlab/A-Dataset-for-Automatic-Violence-Detection-in-Videos),
  350 clips, release agreement for research and education. Its non-violent clips are
  deliberately violence-like, which makes it a false-alarm test.
- **RWF-2000** — [GitHub](https://github.com/mchengny/RWF2000-Video-Database-for-Violence-Detection),
  2,000 real surveillance clips; no redistribution or commercial use without lab approval,
  and the videos are currently withheld.
- **UR Fall** — [Rzeszów](https://fenix.ur.edu.pl/mkepski/ds/uf.html), CC BY-NC-SA 4.0,
  70 sequences, one ceiling-mounted camera.
- **OmniFall** — [Hugging Face](https://huggingface.co/datasets/simplexsigil2/omnifall),
  annotations CC BY-NC-SA 4.0 over CAUCAFall, Le2i, CMDFall, UP-Fall, GMDCSA-24, OOPS and
  others; videos come from each owner.
- **PYSKL 2D skeletons** — [MMAction2 skeleton guide](https://mmaction2.readthedocs.io/en/latest/dataset_zoo/skeleton.html):
  `hmdb51_2d.pkl` (213 MB), `ucf101_2d.pkl` (1.07 GB), `ntu60_2d.pkl` (705 MB), HRNet
  COCO17 poses. No licence on the pickles; source datasets are research-use. Matches the
  ST-GCN++ candidate's input format directly.

### Found and not registered

- UBI-Fights (site unreachable from here), XD-Violence (no licence found), NTU CCTV-Fights
  (release agreement, same as NTU RGB+D), Toyota Smarthome (research request form),
  Le2i (CC BY-NC-SA 3.0 per secondary sources), Hockey Fight and Real Life Violence
  Situations (sports/YouTube, licence not found), UP-Fall (author permission).

## Local copies (2026-10-27)

Downloaded into the main checkout's `datasets/external/` (each folder has a `.gitignore`
of `*`; nothing is committed). Converted into `behavior-dataset/`, see below.

**`datasets/external/meva/`** — CC BY 4.0, licence text in `annotations-repo/LICENSE`.

- `videos/`: 65 five-minute clips (`*.r13.avi`, 10,126,821,014 bytes) from
  `s3://mevadata-public-01/drops-123-r13/`; all 65 match their S3 ETag (plain or
  multipart MD5).
- `annotations-repo/`: sparse clone of the Kitware meva-data-repo at
  `421841a75577b697c314e952e585aecbb1b99e17` with every `*.activities.yml` (2,212 clips) and
  the `*.geom.yml` (actor boxes) and `*.types.yml` of the 65 downloaded clips.
- `meva_selection.json`: chosen clips, per-activity counts, source annotation file
  (`kitware` evaluation-level or `kitware-meva-training` training-level).
- `tools/`: `meva_index.py`, `meva_fetch.sh`, `meva_urls.txt` (URL, clip, bytes).

Of 750 clips containing a target activity (112 GB), clips were picked greedily until each
activity had at least 200 instances, preferring small files and penalising a camera already
picked: 19 cameras, 3 sites.

| MEVA activity | instances | VisionAI folder |
|---|---|---|
| person_sits_down | 662 | sitting_down |
| person_stands_up | 771 | standing_up |
| person_texts_on_phone | 859 | using_phone |
| person_talks_on_phone | 208 | calling_phone |
| person_picks_up_object | 1,340 | bending (pick-up) |
| person_embraces_person | 200 | hard-negatives |

Several MEVA cameras film the same moment, so split by date and time window, never by clip.

**`datasets/external/caucafall/`** — CC BY 4.0, Mendeley doi:10.17632/7w7fccy7ky.4.
`files/` mirrors all 40,209 files (8,319,331,004 bytes): 100 `.avi` (10 subjects x 10
activities), PNG frames, per-frame `.txt` labels, the details spreadsheet. Every file is
checked against the SHA-256 Mendeley publishes, listed in `file-manifest.json`;
`tools/cauca_fetch.py` is the downloader. Split by subject.

## Converted into behavior-dataset (2026-10-27)

`training/ingest_meva.py` and `training/ingest_caucafall.py` write the clips into
`behavior-dataset/<label>/` and one manifest line per clip into
`behavior-dataset/manifests/` (media and manifests are gitignored; rerun the scripts to
rebuild them). Both share `training/public_action_splits.py`. It places whole groups into
train/val/test, largest group first, then moves or swaps groups while every label gets
closer to the target ratio. The summary file re-checks that no group is in two splits.

**MEVA → 3,993 clips (≈1 GB).** Each `src_status: good` instance becomes one H.264 clip.
The clip covers the activity span plus 1 s either side, capped at 10 s around the middle,
and is cropped to the padded union of the actors' boxes. Skipped instances: 25 `not_good`,
13 `unaudited`, 9 `gladiator_1`. Split groups are date/time windows: clips on one date
that start in the same hour or overlap in time. That gives 14 groups, ratio 70/15/15.

| label | MEVA activity | train | val | test |
|---|---|---|---|---|
| bending | person_picks_up_object | 861 | 283 | 192 |
| standing_up | person_stands_up | 489 | 195 | 83 |
| sitting_down | person_sits_down | 513 | 51 | 92 |
| using_phone | person_texts_on_phone | 571 | 128 | 146 |
| calling_phone | person_talks_on_phone | 155 | 21 | 15 |
| hard-negatives | person_embraces_person | 131 | 35 | 32 |

The window split removes the same moment filmed from another camera. It cannot remove the
same actor on another day, because MEVA does not publish actor identities. Crops include
neighbours when people stand close. ffmpeg reported 43 non-fatal H.264 reference-frame
notices while seeking into the source; frame counts matched the manifest on spot checks.

**CAUCAFall → 100 clips**, copied byte for byte, split by subject 6/2/2 (the 60/20/20 of
`train_fall_r3d18_v2`):

- train: subjects 2, 3, 5, 7, 9, 10;
- val: subjects 1, 6;
- test: subjects 4, 8.

Labels:

- five fall directions → new `falling` folder (50 clips), with `first_fall_frame` taken from
  the authors' per-frame labels;
- kneel and hop → `hard-negatives`;
- pick up → `bending`;
- sit down → `sitting_down`;
- walk → `walking`.

`falling` feeds the separate fall model only; it is not an alert `BehaviorKind`.

## SPHAR subset and GMDCSA-24, pose candidate (2026-10-28)

`training/ingest_sphar.py` registers a licence-filtered SPHAR checkout: `utint_`
(UT-Interaction punch/kick/push → `punching`/`fighting`; handshake/hug/point →
`hard-negatives`), `virat_` (walking, running, car/vehicle → `normal`,
gesturing → `hard-negatives`, at most 40 per class per scene) and `meva_`
sit-downs train; `bitint_` and `casia_` get `split: benchmark` and are never
trained on; every other prefix is ignored. Groups: UT sequence, VIRAT scene,
MEVA date. `training/ingest_gmdcsa24.py` registers GMDCSA-24 with its timed
segments, split by subject. These clips feed the skeleton classifier in
`docs/pose-action-training.md`; results in
`reports/pose-action-candidate-20261028.md` (candidate, not promoted).

## What this does not change

No behaviour is added to `BehaviorKind`; punching, fighting, slapping and holding_weapon
stay fail-closed. Every source above is staged or from other cameras, so any model trained
on it still needs the promotion path in `docs/real-cctv-data-sources.md`, ending with
labelled clips from the deployment camera. Media stays under `datasets/external/` and is
never committed.

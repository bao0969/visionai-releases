# fall_r3d18_v2 — training data provenance

## Dataset
- Name: GMDCSA24: A Dataset for Human Fall Detection in Videos
- Dataset version cited by upstream README: 1.1.1
- Publisher: Zenodo
- DOI: 10.5281/zenodo.11489420
- Year: 2024
- Upstream author/citation: Ekram Alam et al.
- Upstream repository copy included in this repo: `reports/dataset-sources/gmdcsa24/UPSTREAM_README.md` and `UPSTREAM_LICENSE`

## Exact data used for fall_r3d18_v2
- Total videos: 160
- Classes: ADL, Fall
- Subjects: 1, 2, 3, 4
- Split policy: subject-disjoint
- Train: subjects 2,3 — 91 videos (45 ADL, 46 Fall)
- Validation: subject 4 — 37 videos (20 ADL, 17 Fall)
- Test: subject 1 — 32 videos (16 ADL, 16 Fall)
- Exact per-video manifest: `reports/vps-2026-09-15/fall-r3d18-v2-split.json`

## Training linkage
- Training script: `training/train_fall_r3d18_v2.py`
- Run directory: `runs/visionai/fall_r3d18_v2/`
- Best checkpoint: `runs/visionai/fall_r3d18_v2/weights/best.pt`
- Last checkpoint: `runs/visionai/fall_r3d18_v2/weights/last.pt`
- Epoch history: `runs/visionai/fall_r3d18_v2/results.csv`
- Independent test report: `reports/vps-2026-09-15/fall-r3d18-v2-test.json`

## Final V2 result
- Best validation epoch: 8
- Validation accuracy: 0.7838
- Validation fall precision: 0.6800
- Validation fall recall: 1.0000
- Validation fall F1: 0.8095
- Independent test accuracy: 0.645833
- Independent test fall precision: 0.616667
- Independent test fall recall: 0.770833
- Independent test fall F1: 0.685185
- Test confusion counts: TP=37, TN=25, FP=23, FN=11

## Reproducibility note
The raw dataset directory on the training VPS is intentionally not committed to Git. The upstream source, DOI, license file, exact split manifest, training code, metrics, and model checkpoints are preserved so the training provenance remains reproducible after the VPS is deleted.

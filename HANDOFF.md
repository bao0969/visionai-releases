# VisionAI VPS checkpoint

> **SUPERSEDED.** `PROJECT_STATUS.md` is the source of truth, verified 2026-09-17.
> This file is kept as history. Do not trust its branches, SHAs, blockers or deployment
> state without checking Git, GitHub Actions and production first.

Time: 2026-09-16_09-04-23
Branch: main
Commit before checkpoint: cba3de0c19d28ce44d59f1cd4ad32cec46faa8f7

## GPU
NVIDIA GeForce RTX 3090 Ti, 580.159.03, 23028 MiB

## Training artifacts
runs/visionai/fall_r3d18_v1/args.yaml
runs/visionai/fall_r3d18_v1/weights/last.pt
runs/visionai/fall_r3d18_v1/weights/best.pt
runs/visionai/fall_r3d18_v1/results.csv
runs/visionai/fall_r3d18_v2/args.yaml
runs/visionai/fall_r3d18_v2/weights/last.pt
runs/visionai/fall_r3d18_v2/weights/best.pt
runs/visionai/fall_r3d18_v2/results.csv
runs/visionai/weapon_smoke/args.yaml
runs/visionai/weapon_smoke/weights/last.pt
runs/visionai/weapon_smoke/weights/best.pt
runs/visionai/weapon_smoke/results.csv
runs/visionai/weapon_v1/args.yaml
runs/visionai/weapon_v1/weights/last.pt
runs/visionai/weapon_v1/weights/best.pt
runs/visionai/weapon_v1/results.csv
runs/detect/runs/visionai/phone_fpi_v1/args.yaml
runs/detect/runs/visionai/phone_fpi_v1/weights/last.pt
runs/detect/runs/visionai/phone_fpi_v1/weights/best.pt
runs/detect/runs/visionai/phone_fpi_v1/results.csv
runs/detect/runs/visionai/phone_fpi_smoke/args.yaml
runs/detect/runs/visionai/phone_fpi_smoke/weights/last.pt
runs/detect/runs/visionai/phone_fpi_smoke/weights/best.pt
runs/detect/runs/visionai/phone_fpi_smoke/results.csv

## fall_r3d18_v2 final provenance checkpoint
- Training complete; best/last checkpoints and final metrics are committed via Git/Git LFS.
- Training data source provenance: `reports/fall-r3d18-v2-data-source.md`.
- Exact split manifest: `reports/vps-2026-09-15/fall-r3d18-v2-split.json`.
- Upstream GMDCSA24 README/license snapshot preserved under `reports/dataset-sources/gmdcsa24/`.
- Raw VPS dataset is intentionally not committed; source DOI is preserved for later re-download.

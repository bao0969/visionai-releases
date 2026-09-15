# VisionAI VPS Handoff

Date: 2026-09-15

## Git
Branch: main
Base commit: 7796b158f28e14d1f5333bf9e5c1ec4b410eacf8

## GPU
NVIDIA GeForce RTX 3090 Ti, 580.159.03, 23028 MiB

## Dataset
Root: datasets/external/vps-pack
Size: 16G
Images: 69120
Videos: 489
Total hashed files: 109440

Downloaded:
- CAP validation
- FPI-Det
- GMDCSA24 Fall
- OD Weapon Detection
- SPHAR permissive subset

Skipped:
- D-Fire: Kaggle credentials missing

## Environment
Downloader: .venv-vps / Python 3.12.3
Trainer: .venv-train / Python 3.11.16

PyTorch: 2.14.0+cu130
Torchvision: 0.29.0+cu130
NumPy: 1.25.0
OpenCV: 4.11.0
Transformers: 4.57.1
CUDA: True
GPU: NVIDIA GeForce RTX 3090 Ti

## Current status
Core dataset download COMPLETE.
Dataset checksum COMPLETE.
Training has NOT started.

## Restore tomorrow
1. Rent a new GPU VPS.
2. Clone the repository.
3. Checkout this handoff commit.
4. Restore dataset to datasets/external/vps-pack.
5. Recreate Python environments.
6. Verify dataset SHA256.
7. Continue preprocessing/training.

## Integrity files
reports/vps-2026-09-15/dataset-files.txt.gz
reports/vps-2026-09-15/dataset-sha256.txt.gz

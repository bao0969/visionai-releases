#!/usr/bin/env bash
set -euo pipefail

sudo apt-get update
sudo apt-get install -y git ffmpeg unzip p7zip-full python3-venv python3-pip curl wget

if [ ! -d ".venv-vps" ]; then
  python3 -m venv .venv-vps
fi
source .venv-vps/bin/activate
python -m pip install --upgrade pip wheel setuptools
python -m pip install -r visionai_vps_dataset_pack_2026-09-14/requirements-vps.txt

echo
echo "[OK] Dataset tooling installed."
echo "[NEXT] Install PyTorch matching the VPS CUDA/driver, then:"
echo "       python -c \"import torch; print(torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else None)\""
echo
echo "For LocateAnything dependencies:"
echo "       python -m pip install -r training/requirements-locateanything.txt"

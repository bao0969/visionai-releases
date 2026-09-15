#!/usr/bin/env bash
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

DATE="$(date '+%Y-%m-%d_%H-%M-%S')"

mkdir -p reports/checkpoints

{
  echo "# VisionAI VPS checkpoint"
  echo
  echo "Time: $DATE"
  echo "Branch: $(git branch --show-current)"
  echo "Commit before checkpoint: $(git rev-parse HEAD)"
  echo
  echo "## GPU"
  nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader || true
  echo
  echo "## Training artifacts"
  find runs -type f \( \
    -name 'last.pt' -o \
    -name 'best.pt' -o \
    -name 'results.csv' -o \
    -name 'args.yaml' \
  \) 2>/dev/null || true
} > HANDOFF.md

git add HANDOFF.md reports/ configs/ training/ scripts/ .gitattributes 2>/dev/null || true
git add -f runs/**/weights/last.pt runs/**/weights/best.pt 2>/dev/null || true
git add -f runs/**/results.csv runs/**/args.yaml 2>/dev/null || true

if git diff --cached --quiet; then
    echo "[OK] Nothing new to commit."
else
    git commit -m "checkpoint: VisionAI training $DATE"
    git push origin main
fi

echo "[OK] Training state saved to Git."

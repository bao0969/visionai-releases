#!/usr/bin/env bash
set -euo pipefail

CANDIDATES="${1:-datasets/teacher-proposals/all-candidates.jsonl}"
OUT="${2:-datasets/teacher-proposals/locateanything-proposals.jsonl}"

# LocateAnything is single-image grounding. Use it for object/person localization,
# NOT as automatic truth for temporal fight/fall/shoplifting labels.
python training/locateanything_teacher.py \
  --candidates "$CANDIDATES" \
  --out "$OUT" \
  --query person="person" \
  --query cell_phone="cell phone" \
  --query knife="knife" \
  --query handgun="handgun" \
  --query fire="fire" \
  --query smoke="smoke" \
  --query cigarette="cigarette" \
  --query sitting="person sitting" \
  --query standing="person standing" \
  --device cuda \
  --dtype bfloat16 \
  --generation-mode fast \
  --resume

echo "[DONE] Teacher proposals: $OUT"
echo "[NEXT] Human/official-label review -> task-specific student training -> independent benchmark -> ONNX."

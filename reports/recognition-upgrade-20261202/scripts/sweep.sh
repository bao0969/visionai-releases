#!/usr/bin/env bash
# Tracker parameter sweep on MOT17 train, FRCNN detections, every 3rd frame.
# Writes metrics/sweep/<name>.json; summary printed by sweep-summary.py.
cd "$(dirname "$0")/.."
mkdir -p metrics/sweep results/sweep
run() {
  local name="$1" tuning="$2" ttl="$3" det="$4" stride="$5"
  TRACKER_TUNING="$tuning" TRACKER_TTL_MS="$ttl" node --experimental-strip-types scripts/run-mot.mjs D:/du-an-work/wt-reid downloads/mot17/MOT17/train "results/sweep/$name" byte "$stride" "$det" 0 \
    && venv-torch/Scripts/python.exe -I scripts/eval-mot.py downloads/mot17/MOT17/train "results/sweep/$name" "$det" "$stride" "metrics/sweep/$name.json" > /dev/null 2>&1
}
jobs=0
for m in 0.1 0.2 0.3; do for l in 0.3 0.5; do for c in 500 1000 2000; do for ttl in 2000 3000 5000; do
  name="m${m}_l${l}_c${c}_t${ttl}"
  [ -f "metrics/sweep/$name.json" ] && continue
  run "$name" "{\"matchIou\":$m,\"lowMatchIou\":$l,\"coastMs\":$c}" "$ttl" FRCNN 3 &
  jobs=$((jobs+1)); if [ $jobs -ge 8 ]; then wait; jobs=0; fi
done; done; done; done
wait

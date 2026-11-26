# Checkpoint — fall candidate v2 (skeleton + person box), for Codex / next session

Branch `claude/optimistic-pascal-e6fk3v`. Research only: nothing here is in
`main`, the runtime, the desktop app or production, and no real alert is sent.

## State

| Step | Commit | Status |
|---|---|---|
| Candidate code, model, locked threshold, protocol | `0532fe5` | done (pre-registered before any UB-SuitFall frame was processed) |
| UB-SuitFall ingestion + per angle/activity/subject reporting | `1cb9278`, `93ea2f0` | done (measurement only) |
| UB-SuitFall pose + box extraction | – | done, 108/108 recordings |
| Clean test run (once) and report | this commit | **59/60 falls, 55/60 within 3 s, 0 early, 6/48 false (all lying down)** — `reports/fall-box-20261126.md` |

| Lying down vs falls (validation only) | `9a0148b` | bed/sofa veto helps on validation (1/4 bed lie-downs instead of 2/4); floor lying not separable — `reports/fall-lying-20261126.md` |
| Clean test 2: Le2i + HQFDS (UP-Fall blocked by Drive) | this commit | v2: Le2i 107/130 falls, 103 within 3 s, 2 early, 0/60 false; HQFDS ADL 4/237 false; veto not better — `reports/fall-clean2-20261126.md` |
| TypeScript port of v2 + veto, parity 1e-9 | `bc34f93` | `lib/ai/fall-box-candidate.ts`, not imported by the app |

Still open: deliberate lying on the floor (UB 6/6 false), recall in rooms like
Le2i Home_01, UP-Fall (`python -m training.fetch_upfall video` retries Drive).

Locked: model sha256 `a139af3932791f13eb05f2b72041453ed6e6420ee6d17fd069c7b60ad05f0a42`,
threshold `0.8808565506525631`, event = first 3 s window of any tracked person
with P(fall) above the threshold. Validation at the lock: 54/73 falls, 54/71
within 3 s of onset, 0 early, 6/325 false clips.

## Rerun from scratch

```bash
# public data (see training/ingest_fall_sources.py), then
python -m training.fall_sealed_splits
python -m training.extract_person_boxes --manifest behavior-dataset/manifests-sealed/<source>.jsonl --splits train,val
python -m training.fall_box_candidate train --out work/fall-box      # must reproduce the sha above with sklearn 1.7.2 / numpy 1.26.4
```

UB-SuitFall (CC BY-NC-SA 4.0, evaluation only):

```bash
mkdir -p datasets/external/ubsuitfall && cd datasets/external/ubsuitfall
# S01_CCTV-A, S01_CCTV-B, S02_CCTV-A, S02_CCTV-B _Video.zip from https://zenodo.org/records/23884437 (md5 in the protocol)
for s in S01 S02; do for c in A B; do unzip -q ${s}_CCTV-${c}_Video.zip -d $s/CCTV-$c; done; done
# S01/fall_labels.csv and S02/fall_labels.csv from https://github.com/BaboonBongo/UB-SuitFall (commit 32119ee)
cd -
python -m training.ingest_fall_sources ubsuitfall
python -m training.fall_sealed_splits
python -m training.extract_clip_poses --manifest behavior-dataset/manifests-sealed/ubsuitfall.jsonl \
  --out datasets/prepared/pose-actions/poses-3hz-ubsuitfall --fps 3 --workers 4
python -m training.extract_person_boxes --manifest behavior-dataset/manifests-sealed/ubsuitfall.jsonl --splits test \
  --poses datasets/prepared/pose-actions/poses-3hz-ubsuitfall --out datasets/prepared/pose-actions/boxes-3hz-ubsuitfall
python -m training.fall_box_candidate evaluate --out reports/fall-box-20261126 \
  --manifest behavior-dataset/manifests-sealed/ubsuitfall.jsonl --split test --name ubsuitfall \
  --poses datasets/prepared/pose-actions/poses-3hz-ubsuitfall --boxes datasets/prepared/pose-actions/boxes-3hz-ubsuitfall
```

## For integration (Codex), only if a candidate passes

The runtime would need: person boxes kept per track every frame (the dashboard
already has them), the 14 box features in TS, the HGB model exported to JSON
(trees) with a parity fixture against `training/fall_box_candidate.py`, and a
desktop measurement. None of that is started; the UB-SuitFall result decides
whether it is worth doing.

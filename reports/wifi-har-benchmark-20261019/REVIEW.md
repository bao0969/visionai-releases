# WIFI-V3-T1 review log (Claude Code, 2026-10-19)

Roles: Codex CLI 0.162 implemented (`codex exec -s workspace-write`, one session resumed per round).
Claude Code briefed, ran every Python command (Codex's sandbox is denied launching `python.exe`),
reviewed the diffs and accepted or returned the work. Generated files in this folder are produced by
`python -m training.wifi_har.compact` from the full outputs in `runs/wifi-har/full-reports/` (gitignored).

## Round 1: implementation

Codex wrote `training/wifi_har/{data,splits,models,train,metrics,report,__main__}.py`,
`tests/test_wifi_har.py` and `scripts/export-wifi-engine-windows.ts` (runs the production engine with
the same calibration protocol as `scripts/score-wifi-csi-sessions.ts`).

Claude ran: ruff PASS; pytest 18 passed, 1 failed; `--quick` exit 0 in 42 s; full run exit 0,
286 fits, 1,065 s, no errors, ONNX/onnxruntime parity 2.1e-07.

Findings:
- The failing test was a fixture bug (synthetic subject sessions labelled empty), not a code bug.
- Splits are grouped (session, subject, room, dataset), both receivers of a session stay together,
  disjointness is asserted, an identical-window audit refuses to score, augmentation is train-only,
  normalisation is per window. No leakage path found.
- Fairness gap: the heuristic receives an empty calibration recording of the target receiver/room,
  the learned models none. Returned as R2-4.
- Capture chronology (from BUET raw CSV `pc_monotonic_ns`, espectre file dates): empty sessions form
  one block apart from the person sessions. Returned as R2-1 (drift control).
- The production 25-of-50 uplink loss was not modelled. Returned as R2-2.

## Round 2: controls, uplink loss, reference conditioning

New modules only (`controls`, `uplink`, `reference`, `experiment_*`, `experiments`); the hashes of every
file the primary run used were checked unchanged. Claude ran: ruff PASS, pytest 31 passed, quick exit 0,
full exit 0 (1,170 fits, 714 s).

Review: the uplink queue port matches `scripts/score-wifi-monitor.ts` (1 Hz status, depth 40,
drop-oldest, 30 lines per post) and reproduces the 25 reports per post seen in production logs.
Reference shapes for test windows are exactly the heuristic's calibration recordings (never scored);
training references come from training empties only; both asserted in code.
Blocking: outputs were 554 MB / 59 MB JSON and a 409,193-line Markdown file. Returned as round 3.

## Round 3: compact reports

`training/wifi_har/compact.py` rebuilds the committed files from the full outputs without retraining and
enforces size limits. Claude ran: ruff PASS, pytest 32 passed, compaction PASS (124 KB + 427 KB JSON,
145 + 232 Markdown lines).

## Independent checks by Claude

Recomputed from summed confusion matrices in the full summary: BUET leave-one-subject-out macro-F1
heuristic 0.566, logistic A 0.619, logistic B 0.677 (match); empty sessions with a majority of windows
called present: heuristic 3/18, logistic A 5/18. espectre leave-one-room-out scores only 3 empty
sessions (the others are calibration), so its empty figures are thin. The window-pooled espectre
heuristic false presence (0.89) is dominated by one long C6 empty recording (234 windows, all
"present"), the same session the 2026-10-08 scorer already counted as a false session.

## Decision

T1 is VERIFIED as an evaluation with a negative result: no learned candidate, nothing to integrate
or shadow, no firmware change justified by public data. Next: T2 (site-trial ingestion) and the owner's
alternating trial recordings.

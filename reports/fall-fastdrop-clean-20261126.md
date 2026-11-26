# Clean test of the fast box-drop hint (2026-11-26)

## Protocol (written before any result)

- **Rule:** the hint shipped on main at 8443979 (`lib/ai/fast-drop-check.ts`):
  Codex's fast-box thresholds, plus "stays low" for T = 2 s. Every value was
  locked before this test.
- **Evaluation:** with the Python reference, which is parity-tested against the
  TypeScript module on 31 public clips.
  Code: `training/experiments/fall_eviora_20261126/fastdrop_clean_exp.py`.
- **Sets:** UB-SuitFall (108), URFall (70), Le2i (190) and HQFDS (500). All four
  are test-only. Each was opened once before, for candidate v2, and never for
  this rule. They are scored once at 10 Hz and once thinned to 5 Hz, and nothing
  is changed afterwards.
- **Reported per set and per activity:**
  - clips with a hint;
  - for falls with a labelled onset: hints within [onset − 0.5 s, onset + 3 s]
    and the median latency.
- **Not claimed:** anything about the owner's cameras.

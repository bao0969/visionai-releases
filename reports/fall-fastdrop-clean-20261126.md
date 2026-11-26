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

## Results (scored once; `reports/fall-fastdrop-clean-20261126.json`)

| Set | Rate | Falls with a hint | …within 3 s of the labelled onset (median latency) | Non-falls with a hint |
|---|---|---:|---:|---:|
| UB-SuitFall | 10 Hz | **42/60** | 31/60 (2.7–3.4 s) | **2/48**: lying down 2/6; picking up 0/8, sitting 0/12, standing 0/10, walking 0/12 |
| UB-SuitFall | 5 Hz | 38/60 | 23/60 | 2/48 (same two) |
| Le2i | 10 Hz | 69/130 | 26/130 (3.1 s) | 3/60: "other" 3/22, with sitting 0/38 |
| Le2i | 5 Hz | 68/130 | 20/130 (3.2 s) | 3/60 |
| URFall | 10 Hz | 1/30 | 1/30 | **7/40** |
| URFall | 5 Hz | 1/30 | 1/30 | 3/40 |
| HQFDS | 10 and 5 Hz | 0/263 | n/a | 0/237 |

UB-SuitFall falls by type, 10 Hz (hint / within 3 s):
- missed chair: 9 / 7 of 12
- backward: 10 / 7
- sideward: 10 / 10
- forward on hands: 6 / 5
- forward on knees: 7 / 2

Across the four sets at 10 Hz, non-falls got a hint in **12/385 clips (3.1%)**;
at 5 Hz, 8/385.

Reading (post-hoc look at the clips that got a hint; nothing changed):
- **The hint comes late for a 3 s window.** It appears at confirmation + 2 s, so
  the median latency from the labelled fall onset is about 3 s. Many caught
  falls land just outside the window: Le2i 69 caught but 26 within 3 s.
- **URFall non-falls: 7/40, all in recordings adl-30 to adl-40.** In these the
  person crouches and goes down on all fours on the floor (looked at on frames
  around the hint). This is the kneeling gap again: a fast descent that stays
  low.
- **URFall falls: 1/30.** The fall recordings are short (median clip 5 s) and
  often start close to the fall, so there are not three standing samples before
  it, or 2 s of clip after it.
- **HQFDS:** the clips last about 3 s (median 2.9 s), too short to hold standing,
  the fall and 2 s more. The result says nothing about recall here. It does
  show no hint on 237 short everyday clips.
- **Lying down on purpose:** UB-SuitFall 2/6. EVIORA and validation were 0, so
  quick deliberate lie-downs can trigger it.

Verdict: the hint stays as it is on main (display-only "cần kiểm tra"). It is
not an alert candidate: 3.1% of non-falls and no timely recall above 52%. The
gaps to close next, in order:
1. a fast descent to the floor that stays low but is deliberate (kneeling,
   crouching, going on all fours);
2. latency: confirmation + 2 s.

# Deliberate lowering: the fast box-drop hint on HAR Politehnica (2026-11-26)

## Protocol (written before any result)

- **Data:** HAR Politehnica (Zenodo 23544633, CC BY 4.0). NTU-style actions filmed
  by two cameras, 192 people. Fetched: A80 squat down, A101 cross toe touch
  (bending), A8 sit down, A9 stand up, A42 staggering. All are non-falls.
- **Split:** each person goes to "dev" or "test" by a fixed hash of the person id,
  so no person is in both halves.
- **Rule:** the hint shipped on main at 8443979, unchanged. It is scored with the
  Python reference, which is parity-tested against `lib/ai/fast-drop-check.ts`.
  10 Hz COCO person boxes, also thinned to 5 Hz.
- **Reported:** clips with a hint, per half, action and camera.
- **Use of the halves:** the test half is scored once and not used to design
  anything. The dev half may be used later to design a signal against
  deliberate lowering. Any such signal is locked on dev and then measured once
  on the test half.

## Results (scored once; `reports/fall-squat-20261126.json`)

At both 10 Hz and 5 Hz, **no clip got the hint: 0/319**.

| Half | Squat down | Cross toe touch | Sit down | Stand up | Staggering | All |
|---|---:|---:|---:|---:|---:|---:|
| Test | 0/28 | 0/23 | 0/28 | 0/28 | 0/36 | **0/143** |
| Dev | 0/37 | 0/34 | 0/37 | 0/37 | 0/31 | 0/176 |

Dev-half diagnostic, looked at after scoring and not used to change anything:
- The clips are long enough for the rule: median 6.1 s, minimum 3.0 s.
- People are upright in every clip.
- Codex's fast-box rule alone (without "stays low") **did** fire on 7/37 squats
  and 1/37 sit-downs.
- "Stays low" removed all of them: in this set people squat and come back up
  within 2 s.

Reading: a short squat, a toe touch, sitting down and staggering do not trigger
the hint. What does trigger it is staying down after a fast descent: kneeling
(CAUCAFall), going on all fours (URFall) and quick deliberate lie-downs
(UB-SuitFall). That is the remaining gap. A signal for it needs examples of
long kneeling and crawling, which this set does not have.

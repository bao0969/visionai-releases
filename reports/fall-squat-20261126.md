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

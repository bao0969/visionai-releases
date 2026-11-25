# Sealed fall experiments (validation only)

`candidate-runtime.patch` is the fall candidate of commit 904764b (posture
transition + one-scoring confirmation). It is kept out of the runtime: it did
not reach the goal on the sealed test (26/43 caught, 6/40 false clips, see
reports/fall-sealed-20261125.md). Apply with `git apply` to reproduce.

Scripts run from the repository root; they read `work/sealed/*` and
`datasets/prepared/pose-actions/*` built by the commands in that report.

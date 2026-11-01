# Pose action camera trial

CPU classifier over skeletons from the shipped MediaPipe Pose Full model
(Apache-2.0). Retrained 2026-11-01 for the owner's visible camera trial.
Refined for falling/running with combined normal negatives. Evaluation and
limits: `reports/action-recovery-20261101.md` (runtime/threshold revision;
training weights unchanged from `reports/fall-running-20261101.md`).

Training sources:

- UT-Interaction through Alexander Melde's SPHAR dataset, listed as MIT by the
  SPHAR source table: <https://github.com/AlexanderMelde/SPHAR-Dataset>.
- VIRAT Ground through the same SPHAR subset (research and commercial use),
  <https://viratdata.org/>. MEVA sit-down clips through SPHAR, CC BY 4.0,
  Kitware and the MEVA contributors, <https://mevadata.org/>.
- GMDCSA-24, MIT, copyright 2024 Ekram Alam,
  <https://github.com/ekramalam/GMDCSA24-A-Dataset-for-Human-Fall-Detection-in-Videos>.
- CAUCAFall v4, CC BY 4.0, Jose Camilo Eraso, Elena Muñoz, Mariela Muñoz,
  Jesus Pinto; Universidad del Cauca / Universidad de la Amazonia.
  DOI: <https://doi.org/10.17632/7w7fccy7ky.4>.
  Licence: <https://creativecommons.org/licenses/by/4.0/>.
  Videos were converted to skeletons, sampled in time and mirrored for training.
- Running Posture Analysis v1, Ian Chester Tabumpama, CC BY 4.0.
  DOI: <https://doi.org/10.17632/9cr3fjhrzy.1>.
  Licence: <https://creativecommons.org/licenses/by/4.0/>.
  Numbered-runner clips only enter training/validation/test, grouped by runner;
  named/IMG clips are benchmark-only because their identities are unresolved.
  Videos were converted to skeletons, sampled in time and mirrored for training.

BIT-Interaction and CASIA are benchmark-only and never enter training. No raw
training video is shipped. Public staged footage is not a measurement of the
deployment camera. The trial can miss actions and confuse normal movements.

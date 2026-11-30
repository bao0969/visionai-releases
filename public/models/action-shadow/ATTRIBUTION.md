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

## fall-v2.json (fall-only v2 candidate, 2026-11-30)

`fall-v2.json` is a fall-only HGB model (schema `visionai.action_model.v2`,
248 features). Claude Code trained it on 2026-11-29 for the operator's opt-in
"Model ngã v2" trial. The model is display only and never sends alerts.

Training sources:

- HARE Day, training split only. Created by Rawhatur Rabbi, Farhan Md. Siraj,
  Ummay Maimona Chaman, Abtahi Noor, Zonaed Ahmed and Aniqua Nusrat Zereen.
  CC BY 4.0, and the authors ask that it be used for research.
  DOI: <https://doi.org/10.5281/zenodo.24432867>.
  Licence: <https://creativecommons.org/licenses/by/4.0/>.
- GMDCSA-24, MIT, copyright 2024 Ekram Alam.
- CAUCAFall v5, CC BY 4.0, <https://doi.org/10.17632/7w7fccy7ky.5>.
- EDF and OCCU, CC BY 4.0, <https://zenodo.org/records/15494102>.

All videos were converted to skeletons. The model contains no images.

Validation used the separate HARE validation split, with the same browser
runtime as the shipped code. Of 44 falls with a known start time, 32 were caught
within 3 s, and 4 of 320 non-fall clips raised a false alarm. The target of 90%
of falls is not met. The independent test split and the owner's own cameras
have not been evaluated.

Model SHA-256: `fafdf52401b0416849a7fa0f40c551b82043f1514dedd0c8077630eb96354b0b`.
Evidence: `reports/claude-evidence-20261130/` on branch `claude/bold-cannon-mnbgt2`.

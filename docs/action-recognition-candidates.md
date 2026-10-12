# MMAction2 / PySKL integration

VisionAI now has a local offline path from video to action scores:

```text
Video file -> shipped COCO person ONNX -> Roboflow ByteTrack
           -> per-person MediaPipe Full -> COCO17 tracked clip
           -> MMAction2 STGCN++ -> review-only JSON report
```

This is executable integration with a real pretrained checkpoint, not a replacement
for the browser's detector or an assertion of improved Imou accuracy. It does not
send Telegram alerts, upload media, change the existing person tracker, or start
training. It has no Vercel Python endpoint. Use it to evaluate a candidate before
deciding whether a live backend or browser export is justified.

## Selection from the suggested repositories

| Repository | Decision | Reason |
|---|---|---|
| [MMAction2](https://github.com/open-mmlab/mmaction2) | Use the STGCN++ 2D joint candidate | Official config, checkpoint and NTU60 label map; works with COCO17 poses on CPU |
| [PySKL](https://github.com/kennymckormick/pyskl) | Use its STGCN++ algorithm through MMAction2 | PySKL explicitly says the repository is no longer maintained; installing both would duplicate the framework |
| [Roboflow trackers](https://github.com/roboflow/trackers) | ByteTrack in the offline extractor | Provides track IDs across dense frames without changing the current production tracker |
| MMPose / RTMPose | Benchmark later | MediaPipe Full is already shipped; replacement needs evidence from the camera |
| R3D / SlowFast and unofficial fighting demos | Not activated | Need verified checkpoints, appropriate labels and separate video evaluation; a GitHub demo is not camera validation |

MMAction2 source/config code is Apache-2.0; the license is retained at
`training/action_candidates/LICENSE.mmaction2`. Source is pinned to v1.2.0 commit
`4d6c93474730cad2f25e51109adcf96824efc7a3`. The checkpoint is downloaded from the
official `download.openmmlab.com` model zoo and checked against the full SHA-256 in
`training/action_candidates/stgcnpp_ntu60.json`. Weights remain outside Git.

## Install in a separate environment

Run from the repository root. Example for PowerShell and Python 3.11:

```powershell
python -m venv --system-site-packages work/actions-env
$actionPython = (Resolve-Path work/actions-env/Scripts/python.exe).Path
# If torch/torchvision are not already installed, install a compatible pair in
# this venv. The CPU pair tested here is torch 2.13.0 / torchvision 0.28.0:
& $actionPython -m pip install torch==2.13.0 torchvision==0.28.0 --index-url https://download.pytorch.org/whl/cpu
& $actionPython -m pip install -r training/requirements-actions.txt
git clone --depth 1 --branch v1.2.0 https://github.com/open-mmlab/mmaction2.git work/mmaction2-source
git -C work/mmaction2-source rev-parse HEAD
# Verify it prints the commit above. Editable source installation includes the
# DRN namespace missing from the PyPI wheel; no import stubs or patched ops.
& $actionPython -m pip install --no-deps --no-build-isolation -e work/mmaction2-source
& $actionPython -m training.mmaction_candidate --download-assets --assets work/action-models
```

Linux uses `work/actions-env/bin/python` instead. GPU use requires the appropriate
PyTorch CUDA build in that environment; the current workstation test uses CPU.
MMCV-lite suffices for this skeleton path. Its warning about the optional compiled
MultiScaleDeformableAttention operator does not mean that STGCN++ uses that operator.
Do not install these research dependencies into the web project or the global
interpreter. The regular CI suite tests the adapters without installing MMAction2.

## Run on an actual local clip

```powershell
& $actionPython -m training.extract_action_pose --video "C:\path\clip.mp4" --out work/clip-pose.json --max-frames 160
& $actionPython -m training.mmaction_candidate --input work/clip-pose.json --out work/clip-action.json --assets work/action-models --threads 1
```

The extractor verifies the existing COCO and MediaPipe model hashes. Each video
gets a new ByteTrack state. Its FPS metadata configures the tracker, while actual
decoder presentation timestamps determine frame times and cadence. Missing,
reversed or discontinuous timestamps are rejected instead of replaced with
frame index divided by nominal FPS. Per-person
rectangles are padded to squares so a neighbouring person is not unnecessarily
included; padding is removed when projecting landmarks back into source pixels.
An ambiguous pose is rejected instead of attached to the wrong track. Participants
observed by the tracker remain expected participants even when pose extraction
fails: they cannot silently disappear from the quality checks.

Input is limited to 16–600 source frames and at most two identities, matching this
candidate's two-person format. The 8 Hz cadence, 500 ms gap, regular-sampling and
60% visible-pose-frame checks are **VisionAI engineering gates**, not accuracy
guarantees or published NTU60 requirements. Insufficient data is rejected before
model loading/inference. Longer recordings must be split into continuous clips;
crowded scenes need an explicitly selected interaction region.

Existing single-person `training/extract_pose.py` JSON can also be converted:

```powershell
& $actionPython -m training.prepare_action_pose --input work/legacy-pose.json --output work/coco17-clip.json --single-person-reviewed
```

Only use that flag after checking that the same single person remains throughout
the clip. Array position is not a track ID. Untracked multi-person legacy output is
rejected. The newer extractor supplies ByteTrack identities directly.

## Output meaning and limits

- `top_predictions` contains the official 60 NTU labels and model probabilities.
  It is not ground truth, a calibrated camera accuracy, or an event decision.
- `punching/slapping other person` is one combined class. This checkpoint cannot
  distinguish a punch from a slap. It has no dedicated fighting, running or knife
  class. `falling`, `playing with phone/tablet`, `sitting down`, `standing up` and
  walking-towards/apart interactions retain their exact source meanings; they must
  not be renamed into broader VisionAI behaviors.
- MediaPipe visibility is preserved as a **score proxy** through conversion and
  serialization. The checkpoint was trained with another pose distribution;
  mapping joint order alone does not validate that domain transfer.
- This profile uses one uniformly sampled 100-frame inference clip. The model
  zoo's published benchmark uses ten clips. Its reported accuracy is not the
  accuracy of this speed profile or of Imou.
- A closed-set classifier always ranks some known action, even on unsupported
  motion. Every report sets `alerts_enabled=false`, `production_behavior=null`,
  `review_required=true`, `not_ground_truth=true`, `camera_accuracy_verified=false`.
- The dashboard pose loop currently samples about once per second for posture.
  Those samples are too sparse for this fast-action input gate. Copying the model
  into the web deployment does not create dense video input or an accepted alert.

Before activation, evaluate separate Imou recording sessions with human action
labels and normal/confuser clips. Report event misses, false alerts/hour, alert
delay, tracker ID switches and complete pipeline latency. Passing adapter unit
tests or a demo clip only proves that the integration can run.

## Verification

```powershell
python -m pytest -q tests/test_action_pose_bridge.py tests/test_mmaction_candidate.py tests/test_extract_action_pose.py
```

Optional runtime smoke: run the two commands above against a local clip in the
isolated environment. Official MMAction2's `demo/demo_skeleton.mp4` is useful for
compatibility, but is a laboratory demo and must not be treated as an independent
camera benchmark. The pinned source's 72-frame demo has a 200 ms discontinuity;
its full clip fails the cadence gate. Our smoke used the first 66 continuous source
frames (`--max-frames 66`), with decoder timestamps at 30 Hz. This selection tests
runtime compatibility, not recognition accuracy. Preserve reports/media under
`work/` or outside the repository.

# Continuous Wi-Fi sensing development

The requested targets are occupied vs empty (including a still person), and
walking/motion. The owner's office always has people. Quiet signals, a PC idle
interval, missing packets and the desk user leaving are **not empty-room truth**.

## Current evidence

See `reports/wifi-continuous-20261105/`. The new HomeOccupancy candidate was
trained, frozen and evaluated: high within-source performance did not transfer
to other rooms. It is rejected. Checkpoint files remain in the gitignored
`runs/wifi-continuous-20261105/` directory; no production model was replaced.

## CSI-only collection

```powershell
python -m training.wifi_har.capture --out C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\site-continuous-20261105
```

This reconnects to a single Espressif native USB device (303a:1001). An explicit
`--port COMn` handles other adapters. More than one matching device requires an
explicit port. It sends no commands and keeps DTR/RTS low; opening a USB serial
port can still reset some hardware. A busy port is
retried; dashboard USB pairing and this collector cannot own the same port.

The collector stores validated, allowlisted CSI/status/hello fields in hourly
JSONL files, and `capture-status.json`. It captures no keys, mouse activity,
screen, camera, SSID, password, device endpoint or token. Without valid reports
the status is waiting/missing, never a vacancy label. Every captured report is
**unlabelled** until reliable ground truth is supplied. Collection alone is not
training, detection or accuracy evidence.

At 09:38 local on 2026-11-05, Windows no longer enumerated COM3. It returned
at 09:43:58. The first successful connection saw
real 0.6.0 CSI, followed by lengthy CSI stalls despite successful gateway pings.
The owner's only activity label is occupied with mixed activity, which is not
a still/walking training label.

The prepared firmware keeps the 24-frame history at least 22 ms apart while
using every received frame for amplitude/report aggregation. It preserves
native HE indices when the first four bytes are invalid, and retries CSI setup
after a five-second AP-CSI stall, at most once per 15 seconds. None of these
repairs is physical recognition evidence until verified on the board.

Both release and debug compile. After private backups, the first verified 0.6.3
upload booted unconfigured: that image lacked the private Wi-Fi header. It was
rolled back to the original firmware, which reconnected and resumed CSI. The
existing owner macros from the prior Claude checkout are now in the gitignored
header; both values were checked privately against the original application.
The configured 0.6.3 rebuild and verified upload succeeded: runtime reports
connected, CSI and retained pairing with HTTP 202. At 09:56, last-minute input
support was 79.1%, with zero dense 10 s windows. Serial sequence omissions and
radio-sparse periods were both observed. The 48 missing 0.6.3 sequences were all
at startup; after 30 s there were none. **0.6.4 is now uploaded and verified**:
one USB write includes each body/newline, with bounded TX waits and explicit
short-write/lost-byte counters. At 10:04, the observed last minute has 99.6%
support, no gap >400 ms, 299/299 reports with both lag features and 25 eligible
dense 10 s windows. Retained pairing/HTTP 202 is confirmed. Startup losses
remain; different boot/RSSI means this is not proof of the patch's effect.
Never log private Wi-Fi values or commit the
header, application backups or configured firmware images.

Before upload, stop the collector with STOP and wait for its PID/lock to clear.
Read the existing partition table and application into a private backup outside
Git; check offsets against the compiled table. Use the existing min_spiffs
partition scheme and verified Arduino upload, without a flash erase. Resume
collection after the port is released, even if upload fails. Confirm 0.6.3 in
received status, boot separation, packet coverage, jitter availability and gaps.
Do not assume compilation means the board has been updated.
Before upload, also check that the release binary contains the intended private
Wi-Fi values from the working image, without printing them. Compile success
alone does not distinguish a configured image from CI's unconfigured build.
Verify the intended version (currently 0.6.4), not an older example version.

It stops when `STOP` exists in its output directory, or the default 5 GiB cap is
reached. `capture.lock` prevents two collectors writing the same dataset. After
an interrupted process, verify the recorded PID is no longer alive before
removing a stale lock. Do not remove a live collector's lock.

For labels, use the existing Wi-Fi trial recorder in the dashboard and export a
completed operator trial (`docs/wifi-trial-recording.md`). In an occupied office,
record background / walking / still; keep the still segment longer than 130 s.
These can evaluate motion and occupied stillness; they cannot measure empty-room
false positives. Do not mark background empty to make a training job eligible.

## Automatic filtering of natural office CSI

The owner chose to keep collecting ordinary office activity and filter it
automatically. This proceeds without requiring a controlled still/empty trial.
The CSI collector continues independently; no PC input/screen/camera is captured.

```powershell
python -m training.wifi_har.capture_filter --root C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\site-continuous-20261105 --output C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\site-continuous-20261105\filtered-v1 --watch
```

Omit `--watch` for a single pass. The watcher processes changed input every
60 seconds. It streams bounded lines and one 50-report buffer, keeping only
small bootstrap statistics per instrument partition. The original captures
remain intact. Source files are read to fixed byte-prefix snapshots with SHA-256.

Windows never overlap or cross boot, firmware, channel/CSI-length, replay,
queue-drop or >400 ms gap boundaries. Legacy recordings without boot ids stay
in the raw archive but are excluded. Require fresh connected status, both lag
features, nonzero power, >=95% observed support and <=1.5 s host-delivery spread.
A window contains 50 observed reports spanning approximately 10 seconds
(extent 9.8–10.2 s); missing samples are never interpolated. These descriptors
are not a claim of exact production-model input parity or independently labelled
10-second human activities.

`windows.jsonl` contains source/sequence references, quality statistics and
`label: null`, `truth_source: none`, `supervised_training_eligible: false`.
Relative variation bands use mean slow decorrelation and quartiles fitted
exclusively to the first 30 eligible windows per boot/firmware/channel/length
partition. Later data cannot change those bootstrap thresholds. Fewer than 30
windows yields `insufficient_bootstrap`; negligible separation yields
`undifferentiated`. Lower/higher variation describes CSI, not people, walking,
stillness or vacancy; RF changes can also alter it. The partition is not a
known AP identity, independent person or labelled room trial.

`summary.json` records policy, sources, thresholds and the output SHA-256.
Read it only together with a matching `windows.jsonl` hash; the manifest is
replaced last. Output is eligible for quality analysis and unlabelled
representation research, not supervised training/evaluation as activity truth.
Re-running the same source produces the same window ids/hash.

`filter.lock` and `filter-status.json` identify the worker. Verify that its PID
is dead before removing a stale lock. A `STOP` file inside `filtered-v1` stops
only the filter; a `STOP` in the parent capture directory stops collection.
Keep the two workers independent. Current worker PID is recorded in the report,
but always inspect the live lock/status before restoring a process. Routine
continuations stay quiet while healthy and do not repeatedly request a
controlled trial after this collection preference.

## Reproduce the HomeOccupancy experiment

Install `training/requirements-wifi-har.txt` using the CPU PyTorch index described
in `requirements-dev.txt`. The workstation's new scikit-learn native wheel was
blocked by Windows Application Control. This pipeline instead uses existing
NumPy/SciPy/PyTorch runtimes, without changing that policy.

Data source: [Gad Gad et al., HomeOccupancy](https://huggingface.co/datasets/gadgadgad/HomeOccupancy),
CC BY 4.0, revision `6eda463a036aa3d8b471522fb3d8828a1c2866ee`.
All nine raw CSV SHA-256 values are pinned in `home_data.py`. Data lives outside
Git. Bounded HTTP ranges are verified against range headers, sizes and the final
publisher SHA-256. Malformed UART rows are dropped without inventing I/Q or time;
clock resets/replays remain errors. A single isolated forward clock spike may be
dropped only when its surrounding valid timestamps are <=1 s apart. Corruption
counts, observed gaps and retained coverage are reported.

```powershell
python -m training.wifi_har.home_data --root C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\home-occupancy --cache runs\wifi-continuous-20261105\cache
python -m training.wifi_har.home_train train --root C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\home-occupancy --cache runs\wifi-continuous-20261105\cache --output runs\wifi-continuous-20261105\home-v1
python -m training.wifi_har.home_train evaluate --root C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\home-occupancy --cache runs\wifi-continuous-20261105\cache --output runs\wifi-continuous-20261105\home-v1
```

Files `_1` train, `_2` select models/thresholds and `_3` are held out. Feature
scaling/landmarks fit training only. No overlapping window crosses partitions.
The 32 candidates include converged standardized logistic/RBF logistic, CNN and
TCN (up to 100 epochs, validation early stopping). Save selection and weights
before opening `_3`; refuse to overwrite a frozen run or re-evaluate its test.
After exposure that test is regression evidence, never a fresh holdout for a
later candidate. Work means desk work, **not walking**. Sleep is **not** seated
office stillness. Gain/RSSI-only and absolute-amplitude controls audit shortcuts.

`home_replay.py` plus `scripts/score-wifi-home.ts` compare the actual production
heuristic at identical complete 10 s window endpoints, calibrated only from
training empty_1. External BUET/espectre data are evaluation-only, never fitted.
An overlapping window is not an independent event/person/room.

This frozen experiment uses the older emulator, which thins whole input frames
to >=22 ms before aggregation. It approximates the old ~45 Hz operating point;
it does not reproduce high-rate amplitude aggregation in 0.6.3. Keep its frozen
receipts unchanged and do not claim current firmware parity from these results.

## OpenCSI research protocol

Source: [Khamaisi, Sigg & Rodrigues, OpenCSI LCN 2026](https://zenodo.org/records/19861032),
CC BY 4.0. Archive size 723,817,579 bytes; publisher MD5
`5cde01eb260d1497ca6ee8b046fce1f3`. Validate the complete archive before training;
also record a local SHA-256. Extract only allowlisted regular files to fixed
paths. Decode Zstd with Node's bundled codec, without another native wheel.

```powershell
python -m training.wifi_har.opencsi_train train --root C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\opencsi-lcn-2026 --cache runs\wifi-continuous-20261105\opencsi-cache --output runs\wifi-continuous-20261105\opencsi-sparse-v1
python -m training.wifi_har.opencsi_train evaluate --root C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\opencsi-lcn-2026 --cache runs\wifi-continuous-20261105\opencsi-cache --output runs\wifi-continuous-20261105\opencsi-sparse-v1
```

Train envA S3 and C6 together (same room); validate envB; freeze before envC is
processed/scored. Two binary classifiers learn occupancy and moving-vs-still;
moving selection penalizes false motion on both empty and occupied-static data.
Reserve each target link's initial **annotated empty** 120 s for calibration;
report static after 130 s and the trailing empty phase separately. Do not pretend
the 56 mesh links are 56 independent room sessions or 56 people.

Strict firmware-rate intake found zero eligible dense windows in envA S3.
For one audited link, 7,616 packets in 300 s occupy only 566 of 1,500 report
slots; server arrivals burst and firmware ticks step backwards. That result is
retained in `opencsi-strict-intake.json`. It is not repaired by interpolation.

The separate R-sparse protocol uses amplitude summaries of actually observed
reports: at least 10/50 slots in 10 s, edges <=1.5 s old, no gap over 3 s.
It omits lag/FFT features and records observed coverage. These sparse windows
are research evidence, never considered complete firmware-rate observations.

This is research representation R: observed 52/256 CSI pairs (the publisher
README says 246, which does not match the C6 raw records) and
server-arrival timing differ from the owner's native firmware buffer/clock.
`runtime_parity` is false even if its holdout is good. A busy office cannot supply
the declared empty bootstrap. These constraints must be resolved and real board
trials measured before any promotion.

## Continue without manufacturing progress

Train when there is new eligible labelled data or a documented algorithm change.
Reuse caches, checkpoints and receipts. Do not spend CPU refitting unchanged data,
select on an exposed test, train on predictions as if they were operator truth,
or call a label/status transition a correct detection. Failed candidates remain
failed. Verify input parity, held-session motion/still recall, vacancy false
positives and signal loss handling on the intended board before declaring success.

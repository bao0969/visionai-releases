# Wi-Fi sensing continuation — 2026-11-05

**Not qualified for reliable office occupancy or stationary-person recognition.**
Owner requested continuous work until real occupied/still/walking recognition.
The office always has people; background and missing data are never vacancy.
No production engine/model, arming or alert behavior was changed by this work.

## New HomeOccupancy training, completed and rejected

Data: [HomeOccupancy, Gad Gad et al.](https://huggingface.co/datasets/gadgadgad/HomeOccupancy),
CC BY 4.0, revision `6eda463a036aa3d8b471522fb3d8828a1c2866ee`.
Nine raw publisher SHA-256 values verified; all raw files outside Git. Malformed
UART rows/clock concatenation are explicitly counted and dropped, not repaired.
Ambiguous backwards clocks/replays remain errors. Windows are derived through
the existing firmware emulator (8 power bins + jitter + slow jitter, 5 Hz).
It thins entire frames to >=22 ms, approximating the former ~45 Hz traffic;
it does not reproduce 0.6.3's high-rate amplitude aggregation. The frozen
receipts remain unchanged and do not establish current firmware parity.

Train `_1`, select `_2`, freeze before opening `_3`; no random overlapping-window
split. Standardized logistic and RBF logistic converge with L-BFGS; CNN/TCN train
up to 100 epochs, selecting by validation loss. **32 fitted candidates**.
Selected model: shape statistics, logistic C=0.01, threshold 0.05. The threshold
is a selected operating point, not a probability/accuracy guarantee.

| Held-out source files `_3` | Result |
| --- | --- |
| Empty false presence | 5/394 windows (1.27%) |
| Sleeping positive | 390/390 windows |
| Desk work positive | 394/394 windows |
| Binary macro F1 | 0.9952 |
| Static sleep after 130 s | 340/340 windows positive |
| Cross-partition exact duplicate windows | 0 |
| Gain/RSSI-only negative control | **Perfect classification** |

These are correlated overlapping windows from just three test files in one
room, not 1,178 independent trials or people. Sleep is not office sitting;
desk work is not walking. A gain-only control matching/exceeding the candidate
exposes condition/label shortcuts even with the file holdout.

The frozen model was then evaluated without fitting on previous public sources:

| External empty source | Recordings mostly classified occupied |
| --- | --- |
| BUET | **18/18** |
| espectre | **18/18** |

It fails all 36 external empty recordings. These sources themselves have known
time/label confounds; this does not rescue the candidate. Reject it. The actual
production heuristic replay also flags all of test empty_3 in HomeOccupancy;
the new within-source fit improves that source but does not transfer.

Receipts: `home-selection.json`, `home-test.json`, `home-validation-search.json`,
`home-external.json`, `heuristic-home.json`. Weights/predictions live in
`runs/wifi-continuous-20261105/home-v1/`; receipts contain checkpoint hashes.
Selection SHA-256: `0f568b78b2d2d8fd49bcd777d4107f19f58adcd943e2d309e7ed74a04b8f9bf3`.
The fixed test is now exposed regression evidence, never a fresh holdout.

## OpenCSI: input audit and separate research

Source: [OpenCSI LCN 2026 dataset, Khamaisi, Sigg & Rodrigues](https://zenodo.org/records/19861032),
CC BY 4.0. Complete archive verified: 723,817,579 bytes, publisher MD5
`5cde01eb260d1497ca6ee8b046fce1f3`. No precomputed calibrated Z-scores are used.
The actual C6 raw data has 256 pairs; its README's 246 is not the observed shape.

Strict intake of envA S3 produces **zero complete firmware-rate windows**.
For the audited first link, 19,063 packets span 749.9 s, with median server
inter-arrival 0.169 ms, 95th percentile 432 ms, maximum 2.43 s. Firmware timestamp
steps include -83,998 us. During the first 300 s, 7,616 packets occupy just
566/1,500 200 ms slots. Do not invent a uniform cadence from packet count.
See `opencsi-strict-intake.json` and `opencsi-clock-audit.log`.

R-sparse is a **separate research representation**, never firmware A: observed
amplitude summaries, >=20% observed report slots, max 3 s internal gap, fresh
edges <=1.5 s, no interpolation/FFT/lag features. It requires the publisher's
annotated empty first 120 s per link, reserved from scoring. A busy office does
not provide this bootstrap automatically. Train both envA chips together,
select envB, freeze before processing/scoring envC. The 56 links share a single
subject/physical trial; they are not 56 independent room sessions.

Research job completed: `runs/wifi-continuous-20261105/opencsi-sparse-v1/`.
16 fits (8 occupancy + 8 moving), selected exclusively on envB; freeze time
02:17:27 UTC precedes envC evaluation 02:18:05 UTC. Both selected RBF models use
gamma=1 and threshold=0.7; occupancy C=1, moving C=10. **Rejected.**

| Unseen room envC C3, combined decisions | Result |
| --- | --- |
| Three-class macro F1 | 0.5338 |
| Empty falsely occupied or moving | 911/5,433 windows (16.8%) |
| Static classified as static | 832/3,099 (26.8%) |
| Static classified as moving | 674/3,099 (21.7%) |
| Moving correctly classified | 984/1,903 (51.7%) |
| Still after 130 s classified occupied or moving | 396/798 (49.6%) |
| Still after 130 s correctly classified static | 297/798 (37.2%) |
| Trailing empty correctly empty | 1,508/2,178 (69.2%) |

These are correlated sparse windows from one held-out physical room trial,
not independent visits. Minimum input coverage is 20%; `runtime_parity` is false.
Do not relax this into a production qualification. Receipts:
`opencsi-selection.json`, `opencsi-test.json`, `opencsi-validation-search.json`.
Selection SHA-256: `fb6fbf8e3112dc3dfde944a50344f8d7e7a959e9d944b17e7b1d00df893fb19f`.

## Ongoing site collection and continuation

CSI-only USB collection initially waited for USB. Around 09:20, Windows exposed
COM3 (303a:1001) and real firmware 0.6.0 CSI was received. The operator confirmed
occupied with mixed activity; this is neither a still nor walking label. CSI
stalled despite increasing successful gateway pings and ESP_OK setup results,
then resumed. USB disappeared around 09:32. At 09:38:52, Windows still exposes
no serial port after the owner's reported reconnect. Watcher PID 15300 retries;
its zero counters are per-process, not a claim that no earlier data exists.
Raw site data/status live outside Git:
`C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\site-continuous-20261105`.
It reconnects to a single Espressif native USB device, validates/allowlists
fields, captures no PC input/screen, sends no commands and keeps DTR/RTS low.
Opening a serial port can nevertheless reset some hardware.
No automatic labels. A STOP file or the default 5 GiB cap stops collection.

### Firmware 0.6.3 maintenance

Two input defects were found: a 24-frame ring lost the 300 ms reference during
high-rate AP bursts, and discarding the invalid first four bytes changed 256
native HE pairs to 254, disabling the trusted-subcarrier mask. The patch spaces
history writes >=22 ms without thinning amplitude samples, and skips invalid
pairs without shifting HE indices. It also retries CSI setup after five seconds
without AP CSI while connected, with a 15-second recovery cooldown.

Release target compilation passed (1,217,532 bytes program, 85,916 bytes globals),
including compile-time regressions for bursts, gaps, millis wrap and HE indexing.
The existing compiler now runs without changing Windows policy. Compile success
does not establish reception or recognition. See `firmware-063-compile.log`.

At 09:34, reading the old partition table failed before opening the absent COM3;
no firmware was written then. COM3 returned at 09:43:58. Private backups of both
application slots, bootloader, OTA metadata and partition table completed;
old/new partition tables match, and NVS was neither read nor erased.

The first upload verified, but booted with Wi-Fi unconfigured because that build
lacked the private header. Restored the original flash regions from backup and
confirmed 0.6.0 connected with CSI arriving again. Existing owner Wi-Fi macros
from the prior Claude checkout were recovered to the gitignored header and
checked privately against both working and new applications. Configured 0.6.3
compile/verified upload succeeded (1,217,574 bytes program, 85,916 bytes globals).
Runtime confirms 0.6.3 connected, CSI, boot identity and retained pairing; uplink
returned HTTP 202. Watcher PID 16548 continues, with zero invalid JSON lines.
No credentials or private binaries belong in Git. See `firmware-maintenance.json`.

At 09:56:28, 496 CSI reports span 180.8 s. Last observed minute: 238 reports,
79.1% observed 200 ms support, 18 gaps >400 ms, longest gap 2.005 s; jitter in
225/238 and slow jitter in 234/238 reports. **Zero dense 10 s windows.** Across
this boot the longest gap is 27.905 s. Two watchdog attempts preceded resumed
CSI, without establishing causality or permanent recovery. Evidence:
`firmware-063-live-input.json`. Pairing/HTTP health is captured without device
identity, addresses or tokens in a new allowlisted uplink diagnostic stream.

Sequence audit initially found 48 omitted protocol sequence numbers across 860
received rows, with no reorder/JSON errors. Extended baseline: 2,068 received
rows, still 48 omitted numbers; **all were in startup**. After 30 s, 2,053 rows
contain zero omissions. Some gaps had only 1–4 new radio
packets over seconds, so serial loss does not explain all missing CSI. See
`serial-sequence-audit.json`. A 0.6.4 patch combines each serial body/newline,
uses bounded TX waits and counts short writes/lost bytes.
The cause of the radio delivery stalls remains unresolved. No recognition
accuracy follows from these input-health measurements.

### Firmware 0.6.4 uploaded and measured

Configured target compilation and verified upload passed: 1,217,808 bytes
program, 85,924 bytes globals. The release image passed version/private-Wi-Fi
preflight before upload. Runtime confirms 0.6.4, connected CSI, retained pairing
and HTTP 202; collector PID 3460 continues. Snapshot 10:04:14:

| Input health | Result |
| --- | --- |
| Last observed minute | 299 reports, 99.6% observed support |
| Gaps >400 ms in that minute | 0 (maximum 210 ms) |
| Both jitter lags available | 299/299 reports |
| Dense 10 s windows | 25, activity-unlabelled |
| Recent sequence omissions / serial-loss counter increase | 0 / 0 |
| Uplink snapshot | Paired; 12 successes, 0 failures, HTTP 202 |

Buffered startup still lost 255 protocol sequences; serial diagnostics rise
to 270 short writes/79,735 lost bytes in startup and then stay constant during
the recent steady interval. Do not conflate this with current live delivery.
Whole-boot support is only 67.0%, including a 43.11 s startup gap. A changed boot
and RSSI prevent attributing the better recent coverage to the USB patch.
Scan diagnostics found two configured-network matches on channel 6 at -55/-68
dBm; current report RSSI is around -64 dBm. No AP identities were captured, so
an association change is a hypothesis, not a measured cause.

Evidence: `firmware-064-live-input.json`, including source byte-prefix hashes,
and `firmware-maintenance.json`. This qualifies input windows for a future
trial, not detection. The owner subsequently chose continued natural office
collection and automatic filtering, without controlled start/end activity
boundaries. Do not label the office empty or label mixed activity as still/walking.
Preserve firmware/boot boundaries in any eventual trial.

### Automatic quality filtering is running

`training/wifi_har/capture_filter.py --watch` runs independently of collection,
once per minute when source data changes. Worker PID 22864 at startup; check
the live lock/status instead of assuming that PID remains valid. Output is
outside Git in the capture directory's `filtered-v1/`. Raw data is retained.
No firmware update or collector restart was needed for this change.

The first pass examined 11,937 CSI reports and exported 144 nonoverlapping
50-report windows. The final guarded implementation's verified snapshot has
**166 unique quality windows**: 13 insufficient-bootstrap, 25 lower-variation,
42 middle-variation, 86 higher-variation. Those are relative signal bands,
**not still/walking/empty labels or 166 independent human trials**. All records
have `label=null`, `truth_source=none`, `supervised_training_eligible=false`.

Filter: fresh connected status, known boot/version, separate channel/length,
monotonic sequence/clock (including replay of a previously seen boot), no
queue-counter discontinuity, both lag fields, nonzero power, observed support
>=95%, maximum gap 400 ms and host-delivery spread <=1.5 s. Legacy packets,
partial windows and buffered startup remain archived but do not pass. No
interpolation. Thresholds are fixed from the first 30 eligible windows in each
instrument partition, with explicit insufficient/undifferentiated outcomes;
later variation cannot retune the bootstrap.

Source byte-prefix hashes and output checksum verified against retained raw
data; output window ids are unique. The implementation/validator fingerprints
are taken at module load, so editing disk sources cannot misidentify a running
worker's code. New tests cover replay, boot/gap/queue/channel boundaries,
delayed delivery, malformed/partial input, privacy, deterministic output and
unchanged bootstrap thresholds. **160 relevant Python tests and Ruff passed.**
Receipts: `auto-filter-first-pass.json`, `auto-filter-current.json`,
`filter-python-tests.txt`, `filter-ruff.txt`; see `filter-verification.json`.

This fulfills automatic collection/filtering without asking the owner to stop
office work. It creates material for unlabelled representation research and
input diagnostics. It does not turn statistical grouping into activity truth
or establish recognition accuracy; failed public candidates stay rejected.

Active thread continuation every 30 minutes:
`ti-p-t-c-wi-fi-sensing-v-ki-m-ch-ng-tr-n-board`. Check existing jobs first,
continue on useful new data/algorithm evidence, and remain quiet on unchanged
state. Never retrain unchanged data to manufacture progress or self-label an
occupied office empty. Local continuation requires the computer/app running.

Real Claude Code was invoked for an independent audit but returned 403
`oauth_not_allowed_for_organization`: the organization disabled subscription
access. No new Claude review was obtained and no access policy was bypassed.
Windows blocked the newly installed scikit-learn native extension; existing
SciPy/NumPy/PyTorch are used without altering Application Control.

Reproduction and collection/STOP instructions: `docs/wifi-continuous-training.md`.
Success still needs independent labelled board trials (walking, still beyond
130 s, observed coverage and empty false positives); a changed status is not a
correct detection.

## Verification

Relevant Python suite, typecheck, ESLint, Vinext and Next builds, secret guard
and current GitHub Actions are recorded in `verification.json`. Synthetic tests
check corruption, gap/truth boundaries, session/room isolation, checkpoint and
feature parity; they are not recognition evidence. Input and firmware checks
now pass for a recent steady interval. The next site steps are sustained
coverage and operator-confirmed walking/still trial boundaries; vacancy false
positives cannot be measured in an always-occupied office. Repeating these
48 fits on unchanged data cannot provide that evidence.

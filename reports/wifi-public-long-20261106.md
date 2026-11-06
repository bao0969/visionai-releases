# Wi-Fi sensing V3: external sources only

The owner cannot collect more locally. Both local workers were stopped with
their STOP markers, existing raw captures were preserved, and the scheduled
continuation was changed to public data only. Historical office CSI remains
unlabelled. No hardware or production change.

| Source | Intake |
| --- | --- |
| [Scheurer, Zenodo 3677366](https://zenodo.org/records/3677366) | CC BY 4.0. Use only room 260, link 4, antenna pair 0. Raw Intel 5300 I/Q: `260-4.csi.json.gz`, 476,909,355 bytes, publisher MD5 `8cf066a95099b5c6cfeb7ddaf05ee8ee`; publisher annotations MD5 `b759dfa24cc9394c92572a6c1b6620fb`. Use room-specific Gone/Stationary/Mobile, with 2 s discarded at both boundaries; other states are unscored. Stationary annotations reach 388 s. Mobile is coarse movement, not a walking-specific label. |
| [Ghostline, Cochinescu et al.](https://arxiv.org/html/2610.18764v1), [recording](https://doi.org/10.5281/zenodo.23337813) | CC BY 4.0. New external pilot held outside model fitting and selection. Whole 38.8 MB archive and cue log verified against publisher SHA-256. Only ADR-018 v1 router-to-S3 frames from six receivers. Raw frame clock agrees with cue start to 113 ms. Read only the raw CSI tar member; do not use video, tracker output or v2 duplicate/mesh frames. Cues delimit two empty phases, seven 15 s stands and two minutes of free walking; trim 2 s at each boundary. |
| EHUNAM (V2's exposed 40 recordings) | 200 windows may enter V3 training only. They provide explicit walking and standing truth. They are not an independent V3 benchmark. |
| [3DO](https://zenodo.org/records/10925351) | Five-minute labelled sitting/walking and separate ten-minute background recordings. The record text limits use to noncommercial research, so this set was not used to fit product candidates. |
| WISDOM, OfficeLocalization, HomeHAR, CSI-Bench, WiFi-Wild, BUET | Reviewed earlier; see V1/V2 reports for raw format, access, licence or overlap limits. No source added simply for a larger window count. |

The long-source split is by whole day, decided before fitting: July 23 train,
July 26 selection, July 30 test (2018, UTC). It separates time, not rooms,
links or participants: this is one office and one occupant. The initial
strict 200 ms intake found just 3 complete windows across the three days
despite 1,858,022 packets; training stopped before a fit. The follow-up is a
**separate 1 Hz research representation**: all ten measured one-second bins
are required per window. No values are inserted in missing bins. Prior 5 Hz
windows are aggregated in groups of five observed bins; log power is
recomputed on their mean. Keep label boundaries and measure the stationary
tail from its own labelled start. Ghostline's six receivers observe the
**same physical trial**, so receiver-window totals are correlated.

The comparison retains V2's original public training and development
partitions, adds the new long-source training/validation days, and leaves the
prior office boot split as is. Compare temporal per-band centering with a
second view that also removes per-frame common-band level changes. Each
view uses two seeds and both scratch and public+office masked pretraining.
The only office windows that can be fitted enter masked pretraining; none
have an activity label. Select the model on development only; gain-only is
a negative control. Both tests are scored from the frozen checkpoint.

Reproduction from the repository root, with the verified sources saved
outside Git in `C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\public-v3-20261106`:

```powershell
$sources = 'C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\public-v3-20261106'
$ehunam = 'C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\public-mix-20261106\ehunam-mc1-a-rx1'
$run = 'runs/wifi-mixed-20261106/v3-reproduction'
python -m training.wifi_har.mixed_long build --previous runs/wifi-mixed-20261106/v2 --run $run --sources $sources --ehunam $ehunam
python -m training.wifi_har.mixed_long fit --run $run
python -m training.wifi_har.mixed_long evaluate --run $run
python -m training.wifi_har.mixed_ghostline --sources $sources --run $run
```

## Frozen results

Nine offline CPU fits used 1,926 labelled training windows (1,177 from the
V2 training split, 200 from the exposed EHUNAM subset and 549 from Scheurer).
The 1,212 development windows were separate. The fit used 1,065 old office
windows only for masked pretraining and kept the other 614 office windows
unlabelled. Mean development scores were 0.7276 for differential with mixed
pretraining, 0.6741 for differential from scratch, 0.6402 and 0.6320 for the
corresponding temporal variants and 0.3437 for the gain-only control.
Selection froze `differential/mixed_ssl-17` at 02:24:10 UTC before the held
Scheurer day at 02:24:14 UTC and Ghostline pilot at 02:24:18 UTC.

| Evaluation | Input coverage | Frozen V3 results |
| --- | --- | --- |
| Scheurer held day, same room and participant | 279/601 eligible windows (46.4%) | Three-class macro F1 0.6597. After 130 s of stationary presence, 98/105 windows detected as occupied and 68/105 classified as stationary, across six annotated phases. 32/34 coarse movement windows identified. 29/63 observed empty windows falsely detected as occupied. |
| Ghostline held ESP32-S3 pilot, new room and receiver type | 238/276 eligible receiver-windows (86.2%) | Three-class macro F1 0.3098. 52/63 walking and 26/37 short standing windows correctly classified. All 138 observed empty windows falsely detected as occupied. |
| ESPectre previously scored regression source | Previously exposed | 85/118 observed empty windows falsely detected as occupied and 25/47 windows after 130 s of stationary presence detected as occupied. |

The frozen V2 candidate was replayed at its native 5 Hz on the same 238
Ghostline receiver-windows after freezing V3. V2 identified 39/63 walking
windows and falsely reported occupancy in 131/138 empty windows. V3 detected
more walks with more false occupancy on this pilot. The candidates differ in
their training sets, features and time resolution. ESPectre and both V3 test
sources are now exposed and must stay out of future independent selection.

**Rejected for deployment.** The research representation lacks runtime
parity, office accuracy remains unmeasured, and the public tests combine low
coverage on the long stationary day with high false occupancy in an
independent room. Both local STOP markers remain in place.

## Run receipts

The [JSON receipts for V1 through V3](wifi-public-runs-20261106/) are in Git.
Local V3 run artifacts are in `runs/wifi-mixed-20261106/v3-coarse`. The strict
200 ms intake that stopped before fitting is in `runs/wifi-mixed-20261106/v3-long`.
The relevant Python suite passed 170 tests, with Ruff and compilation checks.

| Artifact | SHA-256 |
| --- | --- |
| Scheurer raw archive | `4589e3a59017d5b17a73907a66b93e35fda2dd5888ea5087db724933860398f5` |
| Scheurer annotations | `1dfcd80e2c5705d973c4a1439e31a65f2b9214d14a1b6d6e1e8a19b3a9cae0f0` |
| Ghostline pilot archive | `2b8de493f0981bc8437beb042708dcd7edf9d2f70adabc6bc90e01e23b05215a` |
| Ghostline cues | `cdd319ea19576885e98364edfae74abb65058b7c88c37657803e80f21ba7c9e3` |
| `intake.json` | `b61a4726e088213bd27a93e074c8a1c941e54f127036ed339c4991a1b97d50ff` |
| `corpus.npz` | `69b65d72a53ce5855936931d9d1c7149de9168e9cb043d23149d31f9d2709bb1` |
| `selection.json` | `2a739d14c2d747e9bedcd1c4c1f4b6f6b0fe2e8ab2dbd87139a844b4f634b793` |
| `differential/mixed_ssl-17.pt` | `0562e94246e9260194636d835f696d8edea8e8006f91bb88bb93e1d5573603df` |
| `evaluation.json` | `12acb2f5a3def4c6a273e78cd35489a02134dbde471230d0310fcb5d55bbc253` |
| `external-ghostline.json` | `b1f60e398224c5e1868e3ac778b9f7c8970184f4935f670aed2090b615d3f039` |
| `predictions.npz` | `93399902f882b350c285edd4fd3bb7d542fa9c931055a6062c80b52b55102323` |
| `predictions-ghostline.npz` | `b71a8b36917650ef40e343794e332be716a4330008ff0ec938882573c0551193` |
| `ghostline-v2-baseline.json` | `5a5a58938be84b9b72a60846c859491a292e44fc52efb12a643bc63b44e111e8` |

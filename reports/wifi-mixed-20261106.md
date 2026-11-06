# Wi-Fi CSI: mixed public and office pretraining, 2026-11-06

**Eight local CPU fits completed; none qualified for deployment.** The office
signal improved masked reconstruction compared with public-only pretraining,
but did not establish real activity detection. Every neural candidate still
reported occupancy on all 18 empty windows from the new external source.

## Sources and intake

| Source | Use and decision |
| --- | --- |
| [HomeOccupancy](https://huggingface.co/datasets/gadgadgad/HomeOccupancy) | CC BY 4.0. Nine publisher-hash-pinned ESP32-C6 HT20 CSVs. 296 / 296 / 296 nonoverlapping windows for train / selection / previously exposed regression. Empty and binary occupied truth only; neither sleep nor desk work is given an activity label. |
| [ESPectre](https://github.com/francescopace/espectre) | Public repository at `12fce9354d3506290e70a853a4f22866f0e987ef`, used locally for research. Catalog and individual raw recordings hashed. 519 train (bedroom/living room, publisher train role), 243 selection (hobby room, publisher selection role), 417 regression (publisher holdout role; family previously inspected). Exclude marked derivatives of prefixes/tails and mixed PHY. Coarse motion label, not guaranteed walking. |
| Office ESP32-C6, 05 Nov | 91,371 observed CSI reports; 1,692 passed the quality filter, 13 from older firmware excluded. Firmware 0.6.4: 1,065 from later boot reserved for masked pretraining, 614 from a separate earlier boot reserved for offline diagnostics. All activity truth is null; no PC input, screen or camera. |
| [Dubal et al. ESP32 presence data](https://data.mendeley.com/datasets/zycty7ksky/1) | CC BY 4.0, published CSV and README SHA-256 verified. **New source, evaluation only after checkpoint freeze.** 17,008 records / 3 sessions, 54 eligible windows evenly split across empty, relatively stationary present and moving, from 2 sessions in one room. All device clocks zero; use recorded PC timestamps. 8,516 rows exceed signed int8 range; never silently clip. |
| [RF ESP32 v1.0.1](https://zenodo.org/records/23053384) | CC BY 4.0. Inspected GitHub tagged archive `648702d266de0586de1ec0a01154968f8b379a5d`, SHA-256 `d5affe56de808f29386ce696f096c4352b605b1df1e6a18caca32c43318fbe76`. 71 human-activity sessions export 200, 300 or 500 complex frames per session, with separate event timestamps, no verified aligned dense 10 s per-frame clock. No fabricated time or label joins. |
| [OpenCSI](https://zenodo.org/records/19861032) | CC BY 4.0. Available locally, but earlier audit found no dense firmware-rate windows in the evaluated stream. Sparse features need an annotated empty calibration and are not pooled with dense features. |
| [BUET](https://github.com/Tahmid-Mahmud-Fahim/esp32-based-presence-and-motion-detection-using-wifi-csi) | Publicly readable but authors explicitly say no open-source license. No fitting in this run. |
| [WISDOM](https://sense.cse.iitm.ac.in/wisdom/) | Useful ESP32 labels in four locations. Linked separately on Google Drive; no verified reusable raw release included in this run. |
| [Zhuravchak and Kapshii](https://doi.org/10.6084/m9.figshare.14386892.v1) | CC BY 4.0. Three rooms, but 5 GHz HT40, two transmit/two receive antennas. Full 512.7 MB download timed out; excluded. |
| [WiFi-Wild](https://zenodo.org/records/18431784), [ESP32-C6 reference project](https://github.com/Kevin-Firdaus/wifi-csi-human-detection), [UFMG HT40 project](https://github.com/wrlxavier/wifi-csi-presence-detection) | Restricted, full data on request, or raw backups excluded from Git, respectively. |
| [Long-range ESP32](https://zenodo.org/records/8021099), [Wi-Fi 6 office](https://zenodo.org/records/21335109), [OPERAnet](https://doi.org/10.1038/s41597-022-01573-2) | Noncommercial 4 s spectrograms, a 51.8 GB research archive with another radio setup, or Intel 5300 3×3 CSI. Not pooled as native-equivalent windows. |

The common research input is 50 reports × 8 power bands. Public raw
recordings use actual 200 ms bins; missing bins are never imputed. The office
uses the same quality decisions as the watcher and provides the firmware's
observed aggregate powers. All models except the explicit gain control
normalize scalar level to the first five reports. Frequency masks, receiver
format, bandwidth and aggregation still differ: this is **not runtime parity**.

## Experimental protocol and outcome

Compare a supervised CNN from scratch, the same architecture with masked
pretraining on public inputs, and the same with half office inputs during
pretraining. Two fixed seeds each, plus a statistics baseline and a gain-only
control. Mask spans use linear interpolation as the baseline; the model
learns only a residual on masked measurements. The occupied-only supervised
loss sums still and moving probabilities. Balance source/class/recording in
supervised sampling. Train on 815 public windows, select on 539, then freeze
all checkpoints before scoring 713 public regression windows, the held office
boot and the new Mendeley source. Validate exact-window duplicates do not cross
development partitions.

| Variant | Mean development selection score | ESPectre 3-class F1 (by seed) | ESPectre empty false presence | New source empty false presence |
| --- | ---: | ---: | ---: | ---: |
| CNN from scratch | 0.7993 | 0.3621 / 0.4385 | 100% / 100% | 18/18 for both |
| Public-only pretraining | 0.7402 | 0.6922 / 0.6188 | 55.1% / 50.0% | 18/18 for both |
| Public + office pretraining | 0.7698 | 0.7041 / 0.6476 | 55.9% / 50.0% | 18/18 for both |
| Statistics | 0.6508 | 0.3657 | 100% | 18/18 |
| Gain-only control | 0.5889 | 0.3970 | 100% | 16/18; zero moving recall |

Selection score averages recording-level ESPectre 3-class and HomeOccupancy
binary F1 on development. It selected scratch seed 41, before opening the
regression and external results. The selected candidate on the new source:
F1 0.2010, still 1/18, moving 17/18, empty correctly recognized 0/18.
The mixed candidates reached only F1 0.2057 and 0.1690 on that source. On the
47 ESPectre still windows at >=130 s, mixed occupancy recall is 39/47 for both
seeds; they cannot meet that recall without frequent empty false positives.
The new Mendeley source has no eligible >=130 s still windows. Do not count
correlated 10 s windows as independent sessions.

On the held office boot, public-only reconstruction MSE is 0.022168 /
0.021682; mixed reconstruction is 0.021378 / 0.021245 against linear
interpolation at 0.021284. That is a small improvement versus public-only
pretraining, essentially tied with interpolation, and says nothing about
human-state accuracy. Site predictions are retained only as diagnostics.
The external and regression results are now exposed and cannot select
future candidates. No production, alert or firmware change.

## Reproduce

Run from the repository root using the existing CPU Python environment.
Keep raw files and checkpoints out of Git.

```powershell
python -m training.wifi_har.mixed_data --root C:\Users\DP-IT\Downloads\du-an-data\wifi-csi --output runs/wifi-mixed-20261106/reproduction
python -m training.wifi_har.mixed_train train --run runs/wifi-mixed-20261106/reproduction
python -m training.wifi_har.mixed_train evaluate --run runs/wifi-mixed-20261106/reproduction
python -m training.wifi_har.mixed_external --run runs/wifi-mixed-20261106/reproduction --csv C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\public-mix-20261106\mendeley-zycty7ksky-v1.csv
```

Actual receipts in `runs/wifi-mixed-20261106/v1/`:

| Receipt | SHA-256 |
| --- | --- |
| corpus.npz | `478267d2ccdf3cc3053744df34f5f2f7ad74b9e7a1344e74f59ca3fd33e21ca5` |
| intake.json | `ce0cd89cdfcf64bc2e7e2c53e078a522429269aa93d39606500c406e17ca958f` |
| selection.json | `803b4b6039daf8cd5cf801d74658834a2a97323a45e5351ab996d86d80d99921` |
| evaluation.json | `3c0c87f0d2db9d6a7393938616d616872a0d12fdb4ef0b99ea2c291ed1cb134a` |
| external-mendeley.json | `cf687af32fcb30e77ec031d5cfe632d351da94fce790d341170b768c4d8d1759` |
| predictions.npz | `644ea06ca49b1bc8c92e0a652b7685de4f0c1fb1feebf7adc2a101261b6a0736` |

# Wi-Fi CSI V2: more ESP32-C6 labels and a new external test

Nine CPU fits completed. The candidate chosen on development data separates
occupancy from vacancy well in a new EHUNAM basement benchmark, but still
misses most walking there and gives frequent false presence on the older
ESPectre regression set. **Not qualified for deployment or board accuracy.**

| Source | Role in V2 |
| --- | --- |
| [OfficeHAR, Gad et al.](https://huggingface.co/datasets/gadgadgad/OfficeHAR/tree/09ba0b924224b9fb457547d248f872907eaf95cf) | New training source, CC BY 4.0. All four raw files (360,499,778 bytes) match publisher LFS SHA-256. 799,672 valid packets, 126 malformed rows dropped. 308 training windows, 66 later same-recording test windows, separated by a 30 s exclusion around the 80% point. Watching is seated low motion; eating and desk work also imply occupancy. Only empty/occupied truth used. No walking assigned. |
| [Dubal et al.](https://data.mendeley.com/datasets/zycty7ksky/1) | The 54 windows exposed as V1 test are now training-only. No score on them used for V2 selection or evidence. |
| HomeOccupancy and ESPectre | Reused V1 public splits: 815 training, 539 validation, 713 exposed regression windows. |
| VisionAI ESP32-C6 | Reused 1,065 quality windows for masked pretraining and a separate boot with 614 windows for unlabelled replay. Office inputs never enter supervised loss. |
| [EHUNAM, Díaz-Sandoval et al.](https://doi.org/10.1038/s41597-025-06238-4) | New external benchmark, never used to train or select. The [Figshare archive](https://doi.org/10.6084/m9.figshare.28541225) is CC BY 4.0. Retrieved only the 40 predeclared Rx1 members from MC1_01A and MC1_02A, with validated range lengths, matching ZIP directory/local headers, publisher CRC32 and recorded local SHA-256. The 77.7 GB whole archive was not downloaded or full-hash verified. |

Further source screening: [OfficeLocalization](https://huggingface.co/datasets/gadgadgad/OfficeLocalization)
has zone labels and the same publisher's office setup; it was not treated as
walking, stillness or a proven independent room. [HomeHAR](https://huggingface.co/datasets/gadgadgad/HomeHAR)
has no walking label and publisher metadata shows an exact shared file hash
with HomeOccupancy (data2/sleep2.csv), so its whole corpus cannot be treated
as independent. [WISDOM](https://sense.cse.iitm.ac.in/wisdom/) lists suitable
classes, but its public Drive folder timed out here and was not fitted.
[Classroom CSI](https://github.com/drsbg/wifi-csi-sensor) publishes processed
statistics for static posture/arm raises, not continuous raw walking and
vacancy data. [Intel monostatic CSI](https://huggingface.co/datasets/JessicaSanson/Wi-Fi_Monostatic_Human_Sensing_CSI_Intel)
uses a 160 MHz self-sensing laptop setup; [Wallhack1.8k](https://zenodo.org/records/8188999)
has empty and walking but no stationary class and is noncommercial.
[CSI-Bench](https://arxiv.org/abs/2505.21866) is a heterogeneous benchmark;
its specialist tasks were not pooled as equivalent to the board input.
See the V1 report for the previous source screening.

The input remains 50 observed samples × 8 power bands per 10 s window.
V2 compares keeping the spectral shape against subtracting each band's own
first-second reference. The latter removes fixed band-level offsets so the
model has to rely more on temporal changes; masked targets never influence
that reference. For each view compare supervised scratch and mixed masked
pretraining with two fixed seeds. One gain-only control is excluded from
selection. Train on 1,177 public windows; retain the original 539 validation
windows. Select by mean score across seeds, then best seed on development,
without looking at either new evaluation set. Temporal scratch and mixed
pretraining tie on mean validation score (0.7837). The recorded deterministic
selection is temporal/mixed_ssl-17.

The EHUNAM subset contains 20 empty, 10 standing-still and 10 walking
recordings, all from one basement room in two setups with different CSI
cadences and five people appearing in both. Select only receiver 1 to avoid
counting simultaneous receivers as different trials. Verify file truth
against MAT metadata (empty files lack person metadata). The actual
increasing TimeStamp values span the declared ~60 seconds, so interpret
them as cumulative seconds. No gap imputation. The captures use a different
receiver and are a test of transfer, not ESP32-C6 firmware parity.

| Frozen V2 model selected on development | Result |
| --- | --- |
| EHUNAM binary occupancy | **196/200 correct**, binary macro F1 0.980; 2/100 empty false positives and 2/100 occupied misses. Recording-level aggregation: 40/40 binary on this subset. |
| EHUNAM three classes | **Macro F1 0.5975**; standing still 36/50, walking 9/50. Walking recall 9/25 in MC1_01A and 0/25 in MC1_02A. |
| OfficeHAR chronological tail | Empty false positives 1/12; occupied recall 44/54, including only 8/18 for seated watching. Same four recordings as development, so time holdout only. |
| ESPectre exposed regression | Empty false positives 76/118; occupied recall 26/47 in still windows at >=130 s. |

On the new external set, all shape models and the gain control call every
empty window occupied. The four temporal models reduce that to 2–3/100.
Temporal scratch detects 17/50 and 22/50 walks; temporal mixed pretraining
detects 9/50 and 10/50, so these results do not demonstrate a general benefit
from office pretraining. No selecting a better seed on this now-exposed set.
EHUNAM has no still trials >130 s here. Public and native 8-band inputs are
not interchangeable hardware evidence. Actual labelled board recognition
is unverified; no production or firmware change.

Run from the repo using the existing Python and raw assets (outside Git):

```powershell
python -m training.wifi_har.mixed_v2 build --v1 runs/wifi-mixed-20261106/v1 --run runs/wifi-mixed-20261106/repro-v2 --office C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\office-har-09ba0b9 --dubal C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\public-mix-20261106\mendeley-zycty7ksky-v1.csv
python -m training.wifi_har.mixed_v2 fit --run runs/wifi-mixed-20261106/repro-v2
python -m training.wifi_har.mixed_v2 evaluate --run runs/wifi-mixed-20261106/repro-v2
python -m training.wifi_har.mixed_ehunam fetch --data C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\public-mix-20261106\ehunam-repro
python -m training.wifi_har.mixed_ehunam evaluate --run runs/wifi-mixed-20261106/repro-v2 --data C:\Users\DP-IT\Downloads\du-an-data\wifi-csi\public-mix-20261106\ehunam-repro
```

Original run: `runs/wifi-mixed-20261106/v2/`. Selection froze at
01:59:01 UTC and the external receipt was saved at 01:59:25 UTC.

| Receipt | SHA-256 |
| --- | --- |
| intake.json | `2a63175f9d945bc550fe417048d37b2674d44f969e022eb0d7c1fa0e07c0376b` |
| corpus.npz | `33639547424eadb586ddc76ec1ee2ca357845d1a857954c574d545d862824e08` |
| selection.json | `7adf4d2e801343a4bd35b959ef669bd0492079bd7aa669dde46ee82af943a4d7` |
| evaluation.json | `8b5814554398e6720f4a5a775c93c016acabd31934c418cd59817c3b8c7b779c` |
| external-ehunam.json | `864a978265ab2b91ea2d28f04c887d6750a09bb69b657f39cb581edd0db79dab` |
| predictions.npz | `7764b9d137e990f64d30db917f5b2bbdd72e14bf818de12a2c6ab6e4fdcacfaf` |
| predictions-ehunam.npz | `bbe68173bae09feaf1a96a086afdf35d4637f7009b4b161f1f1f47288080d6b4` |

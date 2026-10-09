# ESP32-C6 Wi-Fi CSI receiver

> **Superseded.** The board in use runs the Arduino port in
> [`../esp32c6-csi-arduino`](../esp32c6-csi-arduino) (firmware 0.6.x: HE CSI,
> trusted subcarriers, `jitter`/`jitterSlow`, Wi-Fi uplink). This ESP-IDF
> version (0.1.0) selects legacy L-LTF CSI only, which produced no AP CSI on
> the Wi-Fi 6 test router; keep it for reference, not for deployment.

Target: ESP32-C6FH4 (4 MB flash), ESP-IDF v5.5.5. The firmware receives CSI
from the AP to which the station is connected. It selects only legacy L-LTF
CSI and only frames whose source MAC matches that AP. The Wi-Fi task computes
eight mean squared I/Q amplitude bins and sends bounded records to a FreeRTOS
queue. The telemetry task reports at most 5 records/second by default. The
firmware does not infer a person or an activity.

## Configure

Install ESP-IDF v5.5.5 and activate its environment. From this directory:

```powershell
idf.py set-target esp32c6
idf.py menuconfig
```

Set **VisionAI Wi-Fi Sensing → 2.4 GHz Wi-Fi SSID** and **Wi-Fi password**.
Those values go into local `sdkconfig`, which is ignored by Git. Never
commit `sdkconfig`, firmware images containing credentials, or build logs.
`sdkconfig.defaults` contains only public defaults. A blank SSID allows a
diagnostic flash, but no AP-filtered CSI can be emitted.

## Build, flash, monitor

```powershell
idf.py build
python -m esptool --port COM3 chip-id
idf.py -p COM3 flash monitor
```

Close the serial monitor before opening the browser. In VisionAI enable
`NEXT_PUBLIC_VISIONAI_WIFI_SENSING=true`, open Chrome or Edge over
HTTPS/localhost, and select the board in **Kết nối ESP32**. The browser
chooses a permitted port; it never assumes COM3.

The board emits a `hello` record on boot and periodic `status` records
even without a Wi-Fi connection. `csi_features` requires association and
packets from the AP. Wi-Fi reconnection is retried every 5 seconds without
reboot. Status packets continue during the outage.

For the protocol and current validation state, see
[docs/WIFI_SENSING.md](../../docs/WIFI_SENSING.md).

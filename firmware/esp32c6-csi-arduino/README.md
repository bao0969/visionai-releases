# ESP32-C6 Wi-Fi CSI receiver (Arduino)

Arduino-ESP32 port of `../esp32-c6-wifi-sensing` (ESP-IDF). Same serial
protocol v1, plus optional window features. Target: ESP32-C6FH4 (4 MB),
board package **esp32 by Espressif Systems 3.3.12** (ESP-IDF 5.5).

## Wi-Fi credentials

Copy `wifi_secrets.example.h` to `wifi_secrets.h` in this folder and fill in a
**2.4 GHz** SSID and password. `wifi_secrets.h` is ignored by Git. Without it
the sketch still builds, boots and reports `wifi: unconfigured`.

## Build and upload

Arduino IDE: open `esp32c6-csi-arduino.ino`, select **ESP32C6 Dev Module**,
**Tools → USB CDC On Boot → Enabled**, **Tools → Partition Scheme → Minimal
SPIFFS (1.9MB APP with OTA)** (the HTTPS uplink makes the image 1.2 MB), port
COM3, then Upload.

The bundled CLI does the same:

```powershell
$cli = "$env:LOCALAPPDATA\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe"
& $cli compile --upload -p COM3 --fqbn esp32:esp32:esp32c6:CDCOnBoot=cdc,PartitionScheme=min_spiffs firmware\esp32c6-csi-arduino
```

**USB CDC On Boot must be Enabled.** Otherwise `Serial` is UART0 on the GPIO
pins and nothing appears on the USB port.

Close the Serial Monitor before connecting from the browser; only one program
can hold COM3.

## What it does

- STA mode, power save off, auto-reconnect plus a forced re-association every
  10 s while disconnected.
- CSI with promiscuous RX, keeping only frames whose source MAC is the
  associated AP. ESP32-C6 uses `wifi_csi_acquire_config_t`; the sketch
  enables legacy, HT20/40 and every HE flag, as Espressif's
  `csi_recv_router` example does. A Wi-Fi 6 router talks HE SU to the C6:
  on the test AP every frame was HE SU with `csiLen` 512, and legacy + HT20
  alone produced zero AP CSI. Formats have different CSI lengths, so each
  report aggregates one locked length and only switches after ten report
  windows without it.
- Only trusted HE20 subcarrier pairs (6–126, 130–195) are used: the rest of
  the 256-pair buffer is guard/DC zeros or bytes left from earlier frames.
  Since 0.6.3, an invalid first four bytes are skipped without shifting native
  indices; this keeps the HE mask active for a 256-pair buffer.
- `jitter` = mean of 1 − Pearson r between each AP frame's subcarrier power
  and the newest frame at least 150 ms older; `jitterSlow` the same at 300 ms
  (walking shows more at the slower lag). Earlier firmware (0.4) used the
  frame three earlier: gain-independent, about
  0.01–0.05 in a still area, 0.1–0.6 with a hand waving over the board.
  Debug builds: `-DCSI_DEBUG_RAW` prints two raw frames every 5 s;
  `-DCSI_DEBUG_STREAM` prints every frame's trusted subcarrier powers as
  `# f t=… r=… p=…` for offline analysis (pass via
  `--build-property compiler.cpp.extra_flags=…`).
  Since 0.6.3, only history writes are spaced by at least 22 ms, so high-rate
  bursts cannot overwrite the 300 ms reference. Amplitude/report aggregation
  still uses every queued frame; missing or stale references stay missing.
- CSI is re-applied after every `GOT_IP`, matching the ESP-CSI examples,
  which configure CSI on a connected station.
  Since 0.6.3, five seconds without AP CSI while connected triggers a CSI-only
  disable/reconfigure, at most once per 15 seconds. `recoveries` counts attempts
  in the diagnostic line; a successful SDK call does not prove CSI is arriving.
- Pings the gateway 40 times per second (32-byte ICMP, `SENSING_PING_INTERVAL_MS`) so the AP keeps sending
  frames to the board. Without traffic a connected station can see zero CSI.
- The Wi-Fi callback only bins I/Q power and queues it. Reports leave
  `loop()` at most 5 times per second.
- Since 0.6.4, a serial line and its newline use one bounded write. A 2 ms
  per-attempt USB timeout gives the host time to drain; the bundled core caps
  retries (about 40 ms per blocked ring item). Diagnostics count `serial_short`
  and `serial_lost` bytes; reception/sequence continuity must still be measured.

## Running from a charger (Wi-Fi uplink)

With the board on USB, press **Ghép nối Wi‑Fi** in the dashboard once. The
board stores the server URL, its device id and token in NVS and replies
`{"type":"paired",…}`. Afterwards it needs only power: it posts to the server
over HTTPS (verified with the ESP-IDF certificate bundle), every 2 s while a
dashboard is watching and a status every 15 s otherwise. `{"cmd":"unpair"}`
over serial clears the pairing. The `# uplink` diagnostic line shows
paired/active, interval, success and failure counts and the last HTTP status.

Pairing requires HTTPS, including pairings restored from NVS after a reboot.
HTTP development endpoints must use a trusted HTTPS tunnel. Redirects are
refused so the device token cannot follow a redirect to another server or HTTP.
Previously stored HTTP pairings remain inactive until paired again with HTTPS.
This policy takes effect on the board after recompiling and flashing the firmware.

## Serial output (115200 baud, JSON Lines)

```json
{"type":"hello","protocolVersion":1,"seq":1,"timeMs":312,"chip":"ESP32-C6","firmwareVersion":"0.5.0","firmware":"arduino-csi","bins":8,"core":"3.3.12","idf":"v5.5.x"}
{"type":"status","protocolVersion":1,"seq":9,"timeMs":4312,"wifi":"connected","rssi":-48,"channel":6,"csiEnabled":true,"firmwareVersion":"0.5.0","csiPackets":57,"dropped":0,"pps":31}
{"type":"csi_features","protocolVersion":1,"seq":10,"timeMs":4512,"csiPackets":63,"windowPackets":6,"dropped":0,"rssi":-48,"channel":6,"csiLen":128,"pps":30,"amplitudeMean":212.4,"amplitudeVariance":38.9,"jitter":0.0142,"jitterSlow":0.0215,"amplitude":[120,180,240,260,250,230,190,140]}
```

- `amplitude`: mean squared I/Q power in 8 subcarrier bins, averaged over the window.
- `amplitudeMean`: mean per-frame power. `amplitudeVariance`: variance of the
  per-frame power across the frames in one window, a motion-related feature.
- `pps`: AP CSI frames per second.
- `boot` (0.6.2+, on `hello`, `status` and `csi_features`): a random 32-bit
  id drawn once per boot. The server uses it to tell a reboot (a new id) from
  a replayed post (the same id with a `seq` already counted).

Lines beginning with `#` are diagnostics that the web parser ignores: a boot
scan (`configured_ssid channel=… rssi=…` or `not found on 2.4 GHz`, never
the SSID itself), and every 5 s the four CSI API results, IP, gateway ping
replies/timeouts, total CSI callbacks, non-AP frames, AP frames by
`rx_ctrl.cur_bb_format` (0 11b, 1 11g, 2 HT, 3 VHT, 4 HE SU, 5 HE MU, 6 HE
ER SU, 7 HE TB) and CSI length counts.

Opening the port (Arduino Serial Monitor, browser) may reset the board via
the USB-Serial/JTAG DTR/RTS lines; it reassociates in about 10 s. The firmware never reports presence; the
browser engine derives an experimental state after empty-room calibration.

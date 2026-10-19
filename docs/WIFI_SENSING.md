# ESP32-C6 Wi-Fi Sensing

Status (2026-10-01): measured on the real ESP32-C6FH4 (COM3) with the
Arduino firmware in `firmware/esp32c6-csi-arduino` (Arduino-ESP32 3.3.12,
ESP-IDF v5.5.5). The board associates with a 2.4 GHz AP (channel 10), all
four CSI setup calls return `ESP_OK`, and AP CSI arrives at about 21 frames/s
while the firmware pings the gateway. A 10-minute capture had 0 malformed
lines, 0 sequence gaps, 0 queue drops and `csiPackets` rising 10221 → 23343.
Chrome Web Serial on `localhost` received the live board: firmware/protocol,
Wi-Fi state, RSSI, packet rate, packet age, parse errors 0, calibration
UNCALIBRATED → CALIBRATING → NO PRESENCE, and reconnect with the stored
baseline (READY). **Physical state separation is not validated**: the only
movement data came from an occupied office without ground truth (see
Validation limits). Simulation is labeled and cannot contribute to the camera display.

Update: firmware 0.4.0 and the median calibration rule detect a hand waving
over the board (see the 0.4 section). The production flag was enabled on
2026-10-01 and the owner saw MOTION on `visionai-vn.vercel.app` while waving.

## Architecture

```text
2.4 GHz AP -> ESP32-C6 STA + promiscuous RX -> ESP-IDF CSI callback
  -> AP-BSSID filter -> 8 amplitude bins -> bounded FreeRTOS queue
  -> JSON Lines over USB Serial/JTAG -> Web Serial -> strict v1 parser
  -> rolling statistics + empty-room baseline -> experimental state
```

The callback only performs bounded work. Phase is ignored. Neither firmware
nor web sends sensing telemetry to the server over USB; a board paired over
Wi‑Fi posts its features and the server runs the engine on them (see
"Server-side monitor"). Wi-Fi sensing remains behind
`NEXT_PUBLIC_VISIONAI_WIFI_SENSING=true`; camera alerts are unchanged. The
existing camera display may mention a CSI candidate outside the camera view,
but CSI never creates a danger alert. Simulation is excluded from camera
fusion. The production flag is on since 2026-10-01; detection is validated
for near-field hand motion only.

## Official source and ESP32-C6 constraints

- [ESP-IDF v5.5.5 ESP32-C6 Wi-Fi guide](https://docs.espressif.com/projects/esp-idf/en/v5.5.5/esp32c6/api-guides/wifi.html#wi-fi-channel-state-information-configure):
  enable `CONFIG_ESP_WIFI_CSI_ENABLED`, register
  `esp_wifi_set_csi_rx_cb`, configure `esp_wifi_set_csi_config`, then
  `esp_wifi_set_csi(true)`. CSI callback runs on the Wi-Fi task; disconnected
  STA receives no packets and connected STA receives AP frames. Promiscuous
  mode permits more reception but can reduce Wi-Fi throughput.
- [ESP-IDF v5.5.5 ESP32-C6 Wi-Fi API](https://docs.espressif.com/projects/esp-idf/en/v5.5.5/esp32c6/api-reference/network/esp_wifi.html):
  `wifi_csi_info_t` provides RX metadata, source MAC, a transient `buf`,
  `len`, and `first_word_invalid`. The buffer must be consumed or copied
  before callback return. Channel follows the AP when the STA associates;
  the firmware does not force a channel.
- [Espressif v5.5.5 C6 CSI configuration type](https://github.com/espressif/esp-idf/blob/v5.5.5/components/esp_wifi/include/esp_wifi_he_types.h):
  ESP32-C6 uses `wifi_csi_acquire_config_t` for `wifi_csi_config_t`, with
  separate legacy, HT20/40, and HE flags. The Arduino firmware enables
  legacy, HT20/40 and all HE flags and locks each report to one CSI length;
  on the test router every AP frame was HE SU (`csiLen` 512). The ESP-IDF
  firmware still selects only `acquire_csi_legacy=1` and is expected to see
  no AP CSI from a Wi-Fi 6 router; it has not been run with credentials.
- [Espressif ESP-CSI example and data format](https://github.com/espressif/esp-csi/blob/master/examples/get-started/README.md):
  raw CSI stores signed I/Q components per subcarrier, imaginary then real.
  This project squares and sums each pair, so component order does not affect
  amplitude. It skips the first four bytes when `first_word_invalid` is set.
- [ESP-CSI receiver example](https://github.com/espressif/esp-csi/blob/master/examples/get-started/csi_recv_router/main/app_main.c)
  lists ESP32-C6 support. Its historical setup and packet format are reference
  material; this firmware uses the installed v5.5.5 headers.

CSI packet rate depends on AP traffic, PHY rate, channel, power saving, and
placement. A connected station with no AP traffic may report zero CSI
packets, which is why the Arduino firmware pings the gateway 20 times/s. One AP, one channel, one CSI mode, and stable device positions
are required for a meaningful baseline. The 4 MB ESP32-C6FH4 has one Wi-Fi
radio and 2.4 GHz only. Wi-Fi association requires a 2.4 GHz network.

## Setup and credentials

Validated path: [Arduino firmware](../firmware/esp32c6-csi-arduino/README.md).
Put the SSID and password in `wifi_secrets.h` next to the sketch; Git
ignores it. ESP-IDF path: [firmware README](../firmware/esp32-c6-wifi-sensing/README.md),
SSID and password via `idf.py menuconfig`; local `sdkconfig` is ignored.
No Wi-Fi secret belongs in the web app or JSON telemetry. If the board has no
credentials, it can boot and report `wifi: unconfigured`, but AP CSI is
intentionally suppressed. The repository has no credential to infer.

## Serial protocol v1

115200 baud, UTF-8 JSON Lines. ESP-IDF boot logs may appear on the same USB
stream; the browser ignores non-JSON lines. Data lines are strictly parsed,
limited to 2048 bytes, and carry a monotonically increasing `seq`.
`hello` starts a new sequence epoch. Firmware 0.6.2 and later add `boot`, a
random 32-bit id drawn once per boot (`esp_random()` with the bootloader
entropy source on, before Wi-Fi starts), to `hello`, `status` and
`csi_features`; a new `boot` also starts a new epoch. It is optional: lines
without it, from older firmware, parse as before.

```json
{"type":"hello","protocolVersion":1,"seq":1,"timeMs":0,"chip":"ESP32-C6","firmwareVersion":"0.1.0","bins":8}
{"type":"status","protocolVersion":1,"seq":2,"timeMs":1000,"wifi":"connected","rssi":-51,"channel":6,"csiEnabled":true,"firmwareVersion":"0.1.0","csiPackets":100,"dropped":0}
{"type":"csi_features","protocolVersion":1,"seq":3,"timeMs":1200,"csiPackets":120,"windowPackets":20,"dropped":0,"rssi":-52,"channel":6,"csiLen":128,"amplitude":[350,410,390,450,420,380,360,320]}
```

`timeMs` is monotonic device uptime. `amplitude` holds eight unsigned
mean squared I/Q bin values averaged across packets in the report window.
Raw CSI and MAC addresses are not sent. `csiPackets` counts callback frames
from the selected AP; `dropped` counts full queue drops. The UI displays
packet rate, firmware/protocol, status, RSSI, channel, packet age, parse
errors, and duplicates. It discards duplicate or stale sequence numbers and
clears the partial line decoder on reconnect.

## Calibration and states

Connect live hardware, leave the room empty, and select **Calibrate empty
room** for 20 seconds. At least 30 CSI feature reports are needed. The web
stores the resulting amplitude baseline in localStorage for at most 24 hours.
A channel, CSI length, or bin count change invalidates it. Recalibrate after
moving the AP or board.

The browser takes log amplitude per bin. Presence compares an exponential
moving average (weight 0.25 per report, about 0.8 s) with the baseline bins;
motion is the rolling median (15 reports, about 3 s) of frame-to-frame
change. Both use the median over bins so one bin cannot dominate.
Thresholds come from the empty room itself: calibration replays its frames
through the same statistics and stores their 95th percentiles
(`presenceNoise`, `motionNoise`). Presence fires above 1.5× and motion above
1.25× those values. Measured HE CSI on this board is noisy (frame-to-frame
median ≈ 0.07–0.15 in log amplitude), and fixed thresholds made the earlier
engine never leave NO PRESENCE on real data. Baselines are stored under
`visionai.csi.baseline.v2`; v1 entries are ignored.

States are `UNCALIBRATED`, `CALIBRATING`, `NO PRESENCE`, `PRESENCE`,
`MOTION`, `HIGH MOTION`, and `SIGNAL LOST`. `READY` indicates a restored
baseline before the first new CSI report. Five positive reports enter
presence; ten negative reports leave it; motion above the threshold also
counts as a positive report. A 5-second CSI gap becomes signal lost. These
are experimental heuristics, not a validated human detector. Phase, fall
detection, fighting, and identity are not supported.

`scripts/replay-wifi-csi.ts <capture.log> [--calibrate-from=<s>]` replays a
recorded serial capture through the same parser and engine.

The panel's simulation has empty, entering, standing, walking, sudden
movement, and lost-signal scenarios. Its data is labeled `SIMULATION`, uses
no board, and is excluded from camera fusion.

## Hardware validation plan

After a credentialed firmware build and flash: verify boot `hello`,
`wifi: connected`, `csiEnabled: true`, rising `csiPackets`, nonzero
`windowPackets`, and browser parse error count zero. Close the CLI serial
monitor before Web Serial. Unplug/replug, reconnect through the UI, and
confirm stale data disappears. With the AP and ESP32 fixed, collect:

1. Empty room 20–30 seconds for baseline.
2. Stand between AP and board.
3. Walk across the path.
4. Stand still.
5. Leave the sensing region.

Record variance, motion score, presence confidence, packet rate, and RSSI
for each interval. Do not tune thresholds from simulation or treat a single
run as validation. Low separation means more placement or data work.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| COM3 missing | USB data cable, Windows Device Manager, and USB Serial/JTAG driver. Re-run `python -m esptool --port COM3 chip-id`. |
| COM busy | Close `idf.py monitor`, another browser tab, or any serial terminal. Only one process can hold the port. |
| Browser permission denied | Use Chrome/Edge on HTTPS or localhost and select the port through Web Serial. Browser refresh requires reconnect. |
| Wi-Fi unconfigured or disconnected | ESP-IDF: ignored local `sdkconfig`. Arduino: ignored `wifi_secrets.h`. The boot `# scan` line says whether the SSID is visible on 2.4 GHz; `reason=201` is NO_AP_FOUND. A dual-band router's 2.4 GHz radio was intermittently absent during testing. Firmware retries without reboot. |
| No CSI packets | Verify association, channel, AP traffic and `csiEnabled`. The `#` diagnostic line counts callbacks, non-AP frames and AP frames by `cur_bb_format`. A Wi-Fi 6 AP sends HE SU (format 4) to the ESP32-C6: `acquire_csi_su` must be on. Legacy + HT20 alone gave zero AP CSI on the test router. |
| Low rate or poor signal | Move AP/board, reduce interference, ensure line of sight, inspect RSSI and drops. Promiscuous reception can affect throughput. |
| Baseline invalid | Recalibrate after channel, placement, or CSI format change. |
| Unsupported browser | Use current Chrome or Edge with Web Serial. Simulation remains available. |

## Over Wi-Fi instead of USB (firmware 0.6)

The board no longer has to sit where its USB cable reaches. Once paired, it
posts its `status` and `csi_features` lines to the VisionAI server over HTTPS
and runs from any phone charger; the signed-in dashboard reads them back and
runs the same engine.

- **Pairing** (once, with the board on USB): *Ghép nối Wi‑Fi* asks
  `POST /api/wifi-sensing/devices` (session + same-origin) for a device id and
  a random 256-bit token, and writes them to the board over Web Serial as
  `{"cmd":"pair",…}`. The board stores them in NVS and answers `paired`. The
  server keeps only the token's SHA-256; the token is never shown or logged.
  Up to 5 devices; unpairing (`DELETE ?id=`) revokes the token.
- **Ingest** `POST /api/wifi-sensing/ingest` is outside the session proxy and
  authenticates every request with `X-Device-Id` + `Authorization: Bearer`.
  Bodies are `{"lines":[…]}` (≤ 30 lines, ≤ 32 KiB); each line must pass the
  same strict protocol-v1 parser as the browser, everything else is dropped.
  At most one post per 800 ms per device; 20 failed authentications per
  minute per address are refused.
- **Viewer-driven rate**: a dashboard read marks the device watched (written at
  most every 20 s). Watched boards post every 2 s and their batches are kept
  10 minutes; unwatched boards send only their latest status every 15 s, which
  is a single row update. The response carries `active` and `intervalMs`.
- **Dashboard**: without USB, the panel picks the most recently seen board
  (≤ 2 min) and polls `GET /api/wifi-sensing/stream` every 2 s, spreading each
  batch over the board's own `timeMs` so the engine sees the real spacing.
  A board reboot is recognised by its uptime going back, since its `hello`
  is not sent over the network.
- **Firmware**: `esp_http_client` with the ESP-IDF Mozilla certificate bundle
  (production is `*.vercel.app` ← WR1 ← GTS Root R1), a separate FreeRTOS task
  so CSI reporting never waits on the network, one retry with a fresh
  connection when a kept-alive one has been closed. Builds need the
  *Minimal SPIFFS (1.9MB APP with OTA)* partition scheme (the image is 1.2 MB).

Measured with a local server on the LAN: the dashboard found the board, the
board switched from 15 s heartbeats to 2 s batches within one heartbeat, and
26 posts succeeded with no failures while the panel showed 40–65 frames/s,
packet age ≤ 1.6 s and 0 parse errors.

## The production board was refused: why, and recovery without USB (2026-10-19)

Checked with the Vercel request logs (read-only) after the server monitor
shipped: the real board posts to `/api/wifi-sensing/ingest` every ~15 s and
every post gets **401**, on the 2026-10-16 deployment as well as today's. So
production had never received its data in the visible window, and that, more
than the engine, is why Wi-Fi sensing looked like a demo. The server no longer
knows the board's credentials. The confirmed mechanism (Codex reviewed it):
pairing mints a device before the board acknowledges it, every timed-out or
repeated pairing left a row, and the five-device cap dropped the oldest-created
rows, which included the board actually posting. Database changes or an
explicit unpair would end the same way. Unexplained: committed 0.6.0 backs off
to 60 s after a 401, but the log shows pairs of posts 2 s apart every 15 s, so
the board may run a different build; reading its serial `#` line would tell.

Fixed:

- **Pairing never revokes a board that has posted.** Pairings whose board never
  posted expire after an hour and are dropped first when room is needed; with
  five boards in use pairing is refused (409) instead of evicting one.
- **Refused boards are visible and can be adopted with one click.** A refused
  post with a well-formed id and token and at least one valid protocol line is
  kept as a candidate (id, SHA-256 of the token, claimed firmware, server
  timestamps; at most one write a minute per candidate, ten candidates, one
  hour, a shared budget of 30 writes a minute). The sender still gets the same
  401. The dashboard lists them as "tự khai, chưa xác minh"; "Nhận board này"
  creates the device from the stored hash, bound to an opaque handle that
  changes if the presented token changes, only for ids that do not exist and
  while there is room. The board's next post (within a minute) is accepted and
  monitoring starts, unarmed. Decided with Codex: anyone who can reach the
  endpoint can become a candidate, but adoption needs the owner's click and
  admits at most a sender of forged CSI, which any paired token holder already
  is. A token mismatch on an existing id stays diagnosis only (re-pair on USB).

## Server-side monitor: detection without an open dashboard (2026-10-19)

Until this change the engine ran only in a browser tab, so with no dashboard
open nothing was detected, recorded or reported, and an unwatched board sent
only a status heartbeat. Now every post from a paired board runs the same
engine on the server (`lib/wifi-sensing/monitor.ts`), with its state carried
between posts in Turso (`wifi_sensing_monitor`), and its conclusions written as
events (`wifi_sensing_events`, last 500 per board / 7 days). Designed together
with Codex; no firmware change, so the deployed 0.6.0 board takes part as is.

- **Cadence** (the ingest response's `active`/`intervalMs`, which 0.6.0
  obeys): 2 s while a dashboard watches, 4 s while armed, 10 s while only
  monitored, 15 s status heartbeat when monitoring is off. 0.6.0 keeps a
  40-line drop-oldest queue and posts the oldest 30, so a 10 s post carries
  about 5 s of contiguous reports; 4 s carries all of them. At most two boards
  are monitored by default (one board at 10 s is ~260 000 posts a month on
  Vercel Hobby).
- **Time and holes.** Reports keep the board's own uptime spacing via one
  offset per boot (the smallest observed lag, relaxing slowly for crystal
  drift). A gap of more than 1.5 s between reports restarts the engine's
  rolling windows and presence votes (`breakContinuity`), and motion needs at
  least three samples after a start or gap. Missing data never counts as quiet.
- **Duplicates and reboots.** A firmware retry repeats reports already
  counted and is dropped; a reboot (uptime far behind where the board's clock
  should be) starts a new epoch. Two overlapping posts cannot both write a
  state built from the same old one (version check); events are committed in
  the same transaction, only if that write won.
- **Alerts (armed only).** One per motion episode: about 2 s of consecutive
  MOTION reports after at least 2 minutes of observed quiet, and at most one
  per 5 minutes per board. Arming starts in "waiting for quiet", like an
  alarm's exit delay, so arming an occupied room does not alert at once. The
  alert is committed with the state as a pending record, written to the alert
  history (`cameraId` `wifi:<board>`) and sent to Telegram after the response
  (`after()`), and retried by the next post until both succeed.
- **Boot id (firmware 0.6.2).** Every line carries `boot`, a random id drawn
  once per boot, and the server keeps the current one per board
  (`wifi_sensing_monitor.boot_id`, plus the one before it in `prev_boot_id`).
  When reports carry it, it is the epoch key and the counter heuristics below
  are skipped: a different id is a reboot and starts a new epoch at once,
  whatever the uptime; the same id with a `seq` at or below the last counted
  one is a replay and is dropped; an id equal to the previous boot's is a late
  retry from before the reboot and is dropped too. Uptime going back while
  `seq` still advances within one boot is millis() wrapping, as before. The
  change from a board without an id to one with it (or back) is itself taken
  as a reboot, since it needs a reflash.
- **Boards without a boot id (firmware 0.6.0/0.6.1).** The server tells a
  reboot from a replayed post by its counters (sequence first; a reboot needs
  a small uptime and a `seq` no larger than ~8 lines per second of uptime, or
  a minute of posts whose `seq` keeps growing). An identical early-boot batch
  replayed minutes later is indistinguishable from a real reboot and is taken
  again; with a boot id the same replay is rejected (regression test in
  `lib/wifi-sensing/monitor.test.ts`). The firmware never does that (it
  retries only within one post, and those retries are dropped) and HTTPS
  rules out the network; only a holder of the device token could, and it can
  already post forged reports. Agreed with Codex as non-blocking for 0.6.0.
  **The deployed board still runs 0.6.0** until the owner plugs it into USB
  (COM3) and it is reflashed with 0.6.2; until then the heuristics apply.
- **Signal loss** is derived when the state is read: a board silent for 60 s
  reads SIGNAL LOST, whatever it last concluded.
- **Dashboard.** The Wi-Fi panel shows each board's server state, last
  motion, arm and monitoring switches, and the latest events, refreshed every
  10 s; the board list refreshes with it, so a board that comes online after
  the page loaded is offered for live viewing (it used to be read once).

Scored end to end through the server code with `scripts/score-wifi-monitor.ts`,
which models the firmware queue, 0.3-1.5 s latency and 5 % duplicated posts:

| Set | Setting | Result |
| --- | --- | --- |
| Office, 45 min, 19 walks | monitored, 10 s posts | 17/19 walks reached MOTION (19/19 with the live 2 s stream) |
| espectre, 15 armed person scenarios (empty recordings, then motion) | armed, 4 s | 9/15 alerted, median 5.3 s; all 6 misses are one C6 bedroom whose empty room read MOTION for ten minutes (its calibration was from another day) |
| espectre empty rooms | armed | 2 false alerts in 1.67 h |
| BUET lab, 24 walks after the empty sessions | armed, 4 s | 23/24 alerted, median 4.7 s; 0 false alerts in 0.28 h |
| BUET still person | armed | 12/36 alerted: a motionless person is still not detected |

The motion confirmation length (10 reports) was chosen on these same sets by a
sweep of 2/5/10/15/25; at 2, single jitter bursts in empty rooms alerted and
held the episode open over the real walk that followed (BUET 12/24). There is
no held-out set yet, so these are tuning numbers, not an accuracy claim for a
new room. A local end-to-end run (production build, a fake 0.6.0 board posting
4 minutes of the office recording over HTTP) showed the server calibrating
itself, reporting HIGH MOTION during the walk, the cadence moving 10 s -> 4 s
(armed) -> 2 s (watched) and 0 parse errors or duplicates.

## A motionless person: what was tried, and occupancy instead

On the 45-minute recording, 20 s windows where the operator sat without input
(idle 8–90 s) were compared with windows where the operator had been gone for
over 3 minutes. Per-window separation (AUC, 0.5 = chance):

| Feature | AUC |
| --- | --- |
| Sub-1 Hz drift of log subcarrier power (std of 1 s means) | 0.76–0.79 |
| Breathing band (0.15–0.5 Hz) share of 0.05–2 Hz power | 0.63 |
| Breathing peak on the first principal component | 0.56 |
| Static channel shape vs the "away" profile | 0.62 (drifted 0.06–0.30 while away) |

40 s and 60 s windows did not improve on 20 s. With the board on the desk and
the router across an occupied office, a truly motionless person is not
detectable here; the "away" windows also had other people moving (the engine
saw motion within 10 s of 100 % of them).

Presence is therefore occupancy: it holds for 2 minutes after the last motion
(`PRESENCE_HOLD_MS`), like an office occupancy sensor, and the panel shows how
long ago that motion was. A seated person who types, reaches or shifts at least
every two minutes stays present. Better still-presence needs a different
setup: the seated person between router and board (the body then shadows the
direct path), and an empty-room recording to calibrate against.

## Scored on public recordings from other rooms and boards (2026-10-08)

Every number above comes from one office. To see whether the engine
generalises, it was scored on the public
[espectre dataset](https://github.com/francescopace/espectre/tree/main/data)
(GPL-3.0; used locally for evaluation only, nothing from it ships): 120
recordings, ESP32/S3/C3/C5/C6, four rooms, labelled `empty`, `static_presence`
and `motion`, HT20 CSI at ~100 frames/s.

- `scripts/emulate-csi-reports.py` turns each raw recording into the
  `csi_features` lines firmware 0.6 sends (same trusted pairs, 150/300 ms lags,
  24-frame ring, 200 ms reports; frames thinned to the board's ~45/s so the
  slow lag exists). `tests/test_emulate_csi_reports.py` pins it to the firmware.
- `scripts/score-wifi-csi-sessions.ts` calibrates per board and room on one
  empty recording and scores every other recording of that board and room, plus
  the rest of the calibration recording. Publisher `exclude` recordings are skipped.

| Engine | Motion recordings read present | Still person read present | Empty: MOTION share | Empty recordings mostly "present" | Office walks (45 min replay) |
| --- | --- | --- | --- | --- | --- |
| before | 29/30 | 26/30 (0.84) | 0.079 | 3/18 | 19/19 |
| **after** | **30/30** | **28/30 (0.93)** | **0.053** | 3/18 | **19/19** |

What changed, and why:

- **Deviation factor 3 → 2.** Per 20 s window, no jitter, drift, breathing-band
  or principal-component feature separated a still person from an empty room,
  either from the reports (AUC 0.43–0.63) or from the raw 100 Hz CSI
  (0.47–0.58). Deviation of the smoothed amplitude shape from the empty-room
  baseline did. Lowering its factor raised still-person recordings read as
  present from 0.80 to 0.91 on the tuning split, with empty rooms unchanged.
- **Motion thresholds can rise.** An empty C6 bedroom recorded on another day
  than its calibration had 2.5× the jitter floor and read MOTION for all ten
  minutes, because self-calibration could only lower thresholds. When even the
  quietest tenth of the last five or more minutes is 1.5× louder on both lags,
  the motion thresholds rise to it, capped at 4× the operator's calibration.
  The empty-room shape is never raised. On the office replay this kept 19/19
  walks and lowered MOTION while the operator was away (others moving) from
  0.81 to 0.69.

**Independent check** (not used for any choice above): the BUET ESP32-S3 lab
recordings ([repository](https://github.com/Tahmid-Mahmud-Fahim/esp32-based-presence-and-motion-detection-using-wifi-csi),
no licence stated, local evaluation only; 9 empty sessions, three people
sitting or standing still at six positions and walking, two receivers):
still person read present 6/36 → **13/36**, empty rooms 2/18 → 2/18, walks
20/24 → 20/24. Every miss is on the second receiver, whose empty-room jitter
floor is ~7× the first's and varies 2× between empty sessions; walks there are
bursts whose 3 s median stays near the floor. A 75th-percentile motion
statistic recovered two of those walks but doubled false presence on the
espectre empty rooms (3 → 7/18) and lost an office walk, so the median stays.

Still open: the remaining false "present" empty rooms come from the empty-room
shape itself drifting between days (a still person and a drifted empty room
look the same), and from single jitter spikes held for two minutes. Requiring
longer motion before presence cut those only by costing motion recordings
(27/30 at 5 s). Recalibrate when the room is known to be empty; the baseline
expires after 24 hours.

## Self-calibration (no button needed)

On the board, a calibration taken while people moved nearby raised the busy
warning, and an operator who is busy cannot wait for a still room. The app now
starts calibrating on the first CSI report when no saved baseline exists, and
afterwards evaluates the latest 20 s every 5 s, keeping 10 minutes of these
candidates. It adopts the candidate at the 25th percentile of motion level
when that is clearly (20 %) quieter than the baseline, and saves it. It never
adopts a busier window directly; since 2026-10-08 a floor that stays louder for
minutes can raise the motion thresholds (see the public-recordings section).

Adopting the single quietest window was tried first. Live on the board it
followed a freak lull (motion level 0.007) and then reported HIGH MOTION
continuously for two minutes; the percentile rule replaced it. On the 45-minute
replay, calibrating deliberately on the busiest 20 s converged to the same
thresholds as calibrating on the quietest (17/19 and 18/19 walks detected).
Live, the busy warning cleared after two refinements and states alternated
between NO PRESENCE, PRESENCE and short MOTION bursts. A recording shorter
than about a minute after calibration cannot refine (it needs 12 candidates).

## Firmware 0.5: walking to and from the desk

Board on the operator's desk, router across the office. A 45-minute stream
(122 172 frames, 45/s with a 25 ms gateway ping) was recorded while the
operator worked normally. Labels came from mouse/keyboard idle time: 19
LEAVE/RETURN events (input stops for ≥ 90 s, or resumes after it), with
walking windows of 3 s before to 20 s after a LEAVE and 25 s before to 5 s after a RETURN.
Contrast against the typing level grew with lag: 3-s peaks were 3.7–20× at
300 ms on 17 of 19 events; the other two (1.1×, 1.6×) look like a mouse touch
rather than a walk.

Firmware 0.5.0 sends `jitterSlow` (newest frame ≥ 300 ms older) next to
`jitter` (≥ 150 ms), from a 24-frame time-stamped ring; a reference older than
four lags is skipped. On a separate capture the firmware matched the
recomputation from its own streamed frames (r 0.991 and 0.985). The engine
calibrates both and reports MOTION when either crosses its threshold.

Replayed through the engine, calibrated on the quietest 20 s: 17/19 walking
windows reached MOTION at every slow margin from 1.5 to 3; the shipped margin
3 reports MOTION 42 % of the time while the operator is seated at the desk
(the operator is a moving body next to the board) and 68 % while away (the
office was occupied; this is unlabeled). Hand-wave detection stays 16/16.

The replay also exposed a bug: one report without `jitter` (after a gap in
AP frames) dropped the whole calibration. The baseline now survives up to 25
reports (~5 s) without its motion fields.

Limits: walking was measured near the desk/board path in one office, labeled
by the operator's own leaving and returning. Other people's walking was not
labeled, so false-alarm rates in an occupied room are unknown; an empty-room
recording would measure them. Presence of a motionless person is not detected.

## Firmware 0.4: hand-wave detection validated on a labeled recording

The operator followed an on-screen schedule: 20 s still, then four rounds of
20 s waving a hand 10–20 cm over the board and 20 s still. A debug build
(`-DCSI_DEBUG_STREAM`) streamed every frame's 187 trusted subcarrier powers
(5379 frames, 21.6/s, none dropped). Offline, per-second AUC for waving vs
still was 0.86 for log-power temporal spread and 0.835 for lag-3 jitter, 0.81
for lag-1 jitter. Firmware 0.4.0 therefore compares each frame with the one
three frames earlier (about 150 ms).

`scripts/score-wifi-csi.ts` replays reports through the real parser and
engine, calibrating on each still phase in turn. Reports were emulated from
the streamed frames; on a separate 35 s capture the emulated jitter matched
the firmware's own per report (r = 0.992, median difference 0.0006).

| Calibration rule | Waving phases detected | Still phases mostly quiet |
| --- | --- | --- |
| p95 of rolling motion × 1.5 | 8/16 | 12/12 |
| **median of rolling motion × 1.5 (shipped)** | **16/16** | **12/12** |

Each row covers four calibrations (one per genuinely still phase) × four
waving phases. Per-report accuracy is 0.74–0.79; the still phase right after
a wave reads MOTION 17–47 % of the time while the hand withdraws. The first
"still" phase, when the operator was getting ready, read MOTION 100 % and
calibrating on it raises the busy-calibration warning
(`BUSY_CALIBRATION_JITTER`). This validates near-field hand motion at one
desk, one AP, one board position. Walking-through-the-room, standing still
and presence at a distance are not validated.

## Firmware 0.3: stale CSI bytes and gain-independent motion

Raw dumps of HE SU CSI (`-DCSI_DEBUG_RAW`) showed that pairs from about 196
to 255 are often left over from an earlier frame: byte-identical between
frames seconds apart. Two of the eight amplitude bins sat in that region, and
whole-buffer correlation between consecutive frames was about 0.3. Restricted
to pairs 6–126 and 130–195 (pairs 0–4 and 128 are always zero), consecutive
frames correlate at 0.90–0.995. Firmware 0.3.0 uses only that range and adds
`jitter`, the mean of 1 − Pearson r between consecutive AP frames' subcarrier
power. Correlation ignores overall gain, so AGC steps do not count as motion.

When `jitter` is present the engine uses it as the motion sample, and
presence means motion within the last 10 s; amplitude deviation counts only
above 3× its threshold because it drifts over minutes. On a 5-minute capture
(calibrated on a quiet stretch) jitter's median was 0.012–0.019 while no one
was near the board and 0.11 (p90 0.35) while a person walked to the desk; the
engine held NO PRESENCE for 77 s of quiet and reported MOTION/HIGH MOTION when
the person arrived. Unexplained motion in the first minute is unlabeled
office activity.

## Measured on the real board, 2026-10-01

| Check | Result |
| --- | --- |
| Arduino upload to COM3 | No BOOT button needed; basic sketch printed `ESP32-C6 OK` / `running` |
| Wi-Fi | Connected, channel 10, RSSI −47…−72 dBm over 10 minutes |
| CSI setup | `esp_wifi_set_csi_rx_cb`, `set_csi_config`, `set_promiscuous`, `set_csi` all `ESP_OK` |
| CSI format | AP frames all `RX_BB_FORMAT_HE_SU`, `csiLen` 512; 0 legacy/HT frames from the AP |
| Rate | ≈ 21 AP CSI frames/s (20 Hz gateway ping); 5 reports/s; 0 drops |
| 10-minute capture | 2984 reports, 0 malformed, 0 sequence gaps |
| Web Serial (Chrome 154, localhost) | Live board; parse errors 0; calibration and reconnect worked |

Opening the port from the browser can reset the board through USB-Serial/JTAG
DTR/RTS; it reboots and reassociates in about 10 seconds.

## Validation limits

The movement protocol above has not been run. The board sat in an occupied
office, so there was no empty room and no labeled ground truth. A 10-minute
capture logged host mouse/keyboard idle time as a weak proxy: frame-to-frame
change was higher while the operator was active (median 0.087, p90 0.19)
than after 60 s of inactivity (median 0.070, p90 0.16); the quietest minute
was 0.052 / 0.113 and the busiest 0.112 / 0.324. Calibrated on a quiet
minute, the engine reported presence in 70–84 % of the active minutes and
6–22 % of the quiet ones, but also 68–71 % in two minutes without operator
input, which may be other people. The firmware `amplitudeVariance` did not
separate active from idle. CSI responds to activity; whether it separates
empty, standing, walking and leaving is unmeasured. Do not claim room
presence accuracy from these numbers.

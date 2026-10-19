# Wi-Fi recognition: measurable empty, walking and stationary trials

The site is not yet validated. Accepted posts and changes between MOTION and
PRESENCE demonstrate an operating pipeline, not correct human recognition.
No trained Wi-Fi model is introduced by this change.

The owner clarified that the office always has people. The primary **Bắt đầu ghi
kiểm chứng** operation requests a ten-minute full-rate lease without erasing the
current background or declaring it empty. Mark **Tôi ở xa board · chỉ còn nền văn
phòng**, then local walking, sitting still for three minutes, then background-only
again. The background-motion rate is a comparison, not an empty-room false-alarm
rate. Other people can keep CSI positive while the labelled person is still or
away; the export explicitly says `stationaryPersonIsolated: false`. If local
walking and office background overlap, the single link has not demonstrated
specific-region discrimination. No percentage from this trial qualifies vacancy.

## What changed

- The server has its own explicit empty-room calibration. While disarmed, click
  **Tôi sẽ để phòng trống · hiệu chuẩn máy chủ sau 15 giây**. Everyone must actually
  leave the sensing region. The server waits 15 seconds, ignores older queued
  reports, then collects its 20-second calibration. Automatic calibration without
  that action remains an unverified estimate, not known empty-room truth.
- The operator-empty amplitude reference and presence noise cannot be replaced
  by a quieter occupied window. Motion thresholds can still refine. The original
  reference expires after 24 hours even if thresholds were refined.
- A ten-minute full-rate lease asks existing 0.6.0 firmware for batches every four
  seconds while disarmed. Its queue can then carry all reports in the measured
  queue replay. It returns to the normal cadence after expiry. A viewer uses two
  seconds as before. No arming or Telegram delivery is enabled by calibration.
- Calibrating and missing input cannot contribute observed quiet to an alert episode.

## Actual-room procedure

This optional controlled-room procedure is applicable only when the sensing
region can actually be emptied. It is not required to start the shared-office trial above.

Keep the AP and receiver fixed. Choose a region between them; moving the receiver
changes the reference. In an occupied office, asking only the person at the desk
to leave does not create an empty room. Fans, moving furniture and people elsewhere
can perturb the same radio path. Do not mark those intervals empty by inference.

1. Disarm, start server empty-room calibration, and leave the region for at least
   45 seconds. Return to check calibration is complete and not flagged busy.
2. Start **Kiểm chứng tại phòng**. It records only paired-board API data, not
   the simulation button's generated samples. The recording remains in the tab.
3. Mark empty, leave within 15 seconds, and keep it empty about a minute.
4. Mark walking and walk through the region for about a minute.
5. Mark still and sit as motionless as practical for three minutes. Stationary
   agreement is scored only after 130 seconds, so the two-minute hold cannot pass.
6. Mark empty and leave again for three minutes. False presence during the
   post-exit hold remains visible; no claim of immediate vacancy is made.
7. Stop and download the JSON. Keep a separate recording on another occasion
   for validation if the first is used to tune a model or threshold.

Recompute, without trusting the summary saved in the file:

```powershell
node --experimental-strip-types scripts/score-wifi-trial.ts C:\path\wifi-trial.json
```

The summary reports sampled agreement, empty false presence, walking motion,
stationary presence after the hold, unusable observations and CSI transport
coverage. Missing time is never counted as an empty success. Report timestamps
are mapped from the board clock, rather than assigned at HTTP arrival. Ten-second
transition guards reduce residual mapping/label timing error. Samples from one
recording are correlated and do not supply an independent confidence interval.
No automatic release/accuracy qualification follows from any percentage.

## Reused-data experiments

Source snapshot: `8e4972baa72902d6e4223f8c5213ecd243112bab` plus the changes here.
Local data: `Downloads/du-an-data/wifi-csi/`. Public recordings are used only
for evaluation under their existing restrictions; no source data/model is shipped.

| Experiment | Existing | Candidate | Decision |
| --- | --- | --- | --- |
| Gain normalization, BUET still recordings mostly present | 13/36 | 18/36 | Rejected: empty false sessions 1/18 -> 2/18 |
| Gain normalization, espectre still mostly present | 28/30 | 28/30 | Empty false sessions 3/18 -> 4/18 |
| Operator-empty reference pinned, both public corpora | same rates | same rates | Prevents a demonstrated long-duration reference-erasure bug; no corpus accuracy gain claimed |
| Office, three latency/retry seeds, 10 s -> 4 s posts | 17/19 each, 47% queue lines lost | 17/19, 19/19, 17/19, 0% queue overflow | Full-rate mode is bounded to the trial |

The rejected gain candidate replaces `log1p(amplitude)` with
`log(max(1, amplitude)) - median(log(max(1, amplitude)))` per frame. Everything
else is unchanged. Aggregates are saved under `reports/wifi-recognition-20261019/`.
The 4-second replay uses `postInterval` with an active `fullRateUntil` and the
same queue/drop/latency model as `scripts/score-wifi-monitor.ts`.

## Claude review (2026-10-19, afternoon)

Claude Code reviewed this change once its quota reset. Two defects were fixed with regression
tests (9277557): a board that was offline when the empty-room command was given calibrated on
reports arriving minutes or hours later and pinned that as the operator-empty reference for 24 h
(the reference is now operator-empty only if calibration starts within 10 s of the leave period);
and a retried post of older reports inflated the trial's report count and coverage. The calibration
CAS (version check), the 15 s wait and the queued-report skip were checked and are sound. The
follow-up learned-model benchmark is in `reports/wifi-har-benchmark-20261019/`.

## Claude review handoff (earlier, superseded)

Real Claude Code invocation on 2026-10-19 returned a session-limit error, resetting
at 13:10 Asia/Bangkok. It did not complete an independent audit or review these
changes. The local request/output are preserved in the report directory, not
counted as validation. Next review should challenge:

1. The pinned empty reference, queue timing and calibration/arming races.
2. The experiment scorer's handling of source time, hold time, missing data and labels.
3. The first new site recording: whether stationary versus empty is separable with
   the eight amplitude bins and jitter fields this firmware actually supplies.

If that recording does not separate classes, do not merely lower a threshold or
train/test on random windows from it. Collect separate sessions/positions and
consider firmware-level subcarrier features or receiver placement next. The
[Espressif CSI overview](https://docs.espressif.com/projects/esp-techpedia/en/latest/esp-friends/solution-introduction/esp-csi/esp-csi-solution.html)
describes the richer CSI features available; the current eight-bin uplink does
not carry all of them. The [ESPectre algorithm reference](https://github.com/francescopace/espectre/blob/main/docs/ALGORITHMS.md)
uses full per-packet features and explicit temporal readiness; its published
models cannot be applied to these aggregate reports as if the inputs matched.

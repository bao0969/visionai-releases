# Physical RTSP camera soak and recovery runbook

Status: executable procedure prepared; HARDWARE BLOCKED during the 2026-09-21 audit. Synthetic Electron smoke proves startup/bridge/cleanup only, not camera reliability.

## Prerequisites

- A Windows test machine matching the intended deployment class.
- At least one real RTSP camera; use two or more for the multi-camera phase.
- A test network where Wi-Fi/LAN can be interrupted without affecting production.
- A signed production installer if testing release/update behavior. An unsigned verification installer is acceptable only for pre-release reliability work and must be labelled as such.
- An authenticated operator session so `/api/diagnostics` can be observed. Never paste cookies, RTSP URLs or camera passwords into the report.

Record app/Electron version, commit, Windows build, CPU/RAM/GPU, camera model/firmware, codec/resolution/FPS, transport and whether transcoding is enabled. Redact camera address and credentials.

## Baseline soak

1. Start VisionAI, add the camera through the UI, verify live media and leave monitoring active for at least four hours.
2. In a separate PowerShell window from `electron/`, collect OS process evidence:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\collect-soak-metrics.ps1 `
     -DurationMinutes 240 -IntervalSeconds 10 -OutputPath .\soak-output\baseline.csv
   ```

3. Every 15 minutes record the authenticated diagnostics snapshot: camera state, last frame time, FPS/inference FPS, p50/p95 inference latency, dropped frames, reconnect count and RTSP/FFmpeg failures. Do not capture raw frames or URLs.
4. Confirm there is exactly one intended FFmpeg process per active RTSP session, memory reaches a stable band rather than growing without bound, the last-frame timestamp advances, and duplicate alerts are not produced from a frozen frame.

Do not invent universal CPU/FPS/recovery pass thresholds. Before the run, the product owner and operator must lock thresholds for the actual hardware/camera profile. Record both the threshold and observation.

## Fault matrix

Run each scenario independently and record start time, detection time, recovery time, reconnect-counter delta, FFmpeg process count before/after, stale-frame behavior and operator-visible error.

| Scenario | Action | Required evidence |
| --- | --- | --- |
| Network loss | Disconnect camera network for 60 seconds | Visible reconnecting/error state; finite retry loop; no phantom detection from stale frame |
| Network restore | Restore the same link | Fresh-frame timestamp resumes; one live FFmpeg child; recovery time measured |
| Camera reboot | Power-cycle camera | Failure classified; automatic or operator recovery documented; no duplicate session |
| FFmpeg kill | Stop only the active FFmpeg child | Runtime error and bounded reconnect; no orphan replacement storm |
| App restart | Close and reopen VisionAI | Clean shutdown; zero leftover FFmpeg; saved camera remains encrypted and reconnects only after operator action expected by product |
| Sleep/wake | Sleep Windows, then wake | Stale stream detected; session recovers or gives actionable error |
| Multi-camera | Exercise each configured camera repeatedly | Camera/session IDs do not cross; process count returns to baseline after every stop |
| Repeated start/stop | 50 cycles | No unbounded handles/processes/memory; late events from old sessions ignored |

## Acceptance report

Attach the CSV and a redacted event timeline. Report total camera-hours, reconnect attempts/successes, recovery-time distribution, stale-stream incidents, orphan process incidents, peak/stable memory, CPU observations, duplicate events and every unresolved failure. Separate:

- infrastructure reliability (stream/reconnect/process cleanup),
- inference performance (FPS/latency/dropped frames), and
- model accuracy (requires independently labelled real CCTV data and is not proven by this soak).

A run fails if it leaks credentials, leaves an orphan FFmpeg process, continues accumulating temporal evidence on a stale frame, silently stops monitoring, or cannot explain a recovery failure. Model precision/recall remains NOT VERIFIED until the golden CCTV protocol in `docs/measurement-status.md` is completed.

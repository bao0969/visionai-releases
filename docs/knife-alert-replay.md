# Knife alert replay evidence

Knife image recall and successful held-knife alerts measure different things.
An alert also needs fresh worker evidence, two matching detections in three
scans, association to a person and the unchanged hold timer. Replay runs those
production helpers, including hand evidence when recorded and suppression of
phone boxes covered by a confirmed knife. It does not run the browser decoder,
crop planner, pose worker or ONNX graph itself.

## Capture the result actually available on each video frame

The detection JSONL contract used by `scripts/replay-benchmark.ts` accepts:

```json
{
  "sample_id": "clip-a-frame-17",
  "video_id": "clip-a",
  "camera_id": "cam-a",
  "camera_generation": 2,
  "timestamp_ms": 2400,
  "frame_width": 960,
  "frame_height": 540,
  "people": [{"bbox": [100,100,300,500], "score": 0.9, "posture": "standing"}],
  "phones": [],
  "knives": [{"bbox": [180,180,220,260], "score": 0.7}],
  "knife_scan": {"frame_id": 11, "capture_time_ms": 1900, "generation": 2},
  "quality": {"compromised": false, "reason": "ok"}
}
```

`knife_scan` describes the worker result available at `timestamp_ms`, and
`knives` contains that result's boxes, in frame coordinates. Reuse the same
scan id and capture time while the dashboard is rereading that result; a new
video frame is not necessarily a new knife inference. Set `knife_scan` to
`null` when no result was available. Source/camera changes increment the
generation. Capture time and video-frame time must use the same timeline.
Stale, future or previous-generation results are rejected by the production
freshness policy. Invalid identities/timestamps stop replay.

When fresh pose data was recorded, each person can additionally carry `hands`,
an array of visible hand-point arrays, with `{ "x": number, "y": number }` in
frame coordinates. Missing hand observations retain the dashboard's geometry
fallback. These points must come from inference, not ground-truth hand labels.
Bad-frame `quality` is preserved and cannot support a held-knife alert.

## Score with a locked operating point

```powershell
node --experimental-strip-types scripts/replay-benchmark.ts --detections 'C:/reports/measured-detections.jsonl' --truth 'C:/data/reviewed-events.json' --knife-threshold 0.20 --out 'C:/reports/knife-alert-replay.json'
```

Omitting `--knife-threshold` reads the shipped knife threshold from the model
manifest. An experimental candidate must use its validation-locked threshold.
Capture boxes at or below that score floor, since discarded boxes cannot be
recovered in replay. Truth events retain their video id, and a subject-specific
event only matches the alerted track's recorded ground-truth identity.

Raw per-frame detections without `knife_scan` remain usable as a synchronous
simulation. The report then says `knifeScanTimingMeasured=false`; a knife-alert
benchmark returns `DATA_GAP` and `promotable=false`. This prevents frame-by-frame
inference from being presented as measured worker cadence/latency. Handwritten
timing fixtures are tests, not measured camera evidence.

The report also returns `DATA_GAP` for a knife benchmark if no clip contains a
recorded scan that passes freshness and camera-generation checks. When there is
at least one usable scan and all frames have worker records, clips with no usable
scans still count toward camera time and any missed ground-truth alerts.

`BENCHMARKED`, `evidenceReady=true` and exit code 0 mean that the supplied
inputs can be scored. They do not prove the requested >80% accuracy, corpus
independence or a production promotion. This decision-only tool always reports
`promotable=false` and `promotionStatus=NOT_EVALUATED`, even for perfect replay
scores. Promotion requires the actual locked TEST metrics, source/training leakage audit,
false-alert comparison and runtime verification in `measurement-status.md`.
Report detector precision/recall separately from event recall, missed holds,
time to alert and false alerts per camera-hour. No new camera accuracy follows
from improving the evaluator.

The worker's adaptive crop budget also needs timing from a late reply. The
client may learn a current-generation scan's per-run duration before rejecting
its expired detections. Otherwise a slow initial two-region scan can repeat
indefinitely without reducing to one region. Timing from another camera
generation is ignored, and learning cost never makes stale boxes admissible.

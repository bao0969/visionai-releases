# Imou knife improvement: next recording and evaluation

The shipped knife-v2 missed the office-camera holds recorded on 2026-10-05.
knife-v3 did not improve them and was not promoted. Better capture and a correct
evaluation threshold prepare the next experiment; they do not establish better
camera accuracy or replace the need for reviewed camera data.

## Collect evidence

1. Keep the dashboard visible and verify the Dao scan counter advances. For each
   hold, record the displayed score/stage, worker latency and any stream stalls.
   A worker error or an unassessed/stale frame is not a model negative.
   The phone-conflict stage means the detector produced a candidate and a
   geometric/score heuristic removed it; it does not prove the object was a phone.
   Review the saved frame before assigning a positive or negative label.
2. Use **Lưu ảnh gốc để gán nhãn**, then download the offered image. The button
   captures the current video at its own dimensions
   on click; the filename records those dimensions and capture time. It does not
   prove which Imou stream was selected. Keep media outside Git.
3. Record separate sessions covering the knives actually used, blade orientations,
   distances, lighting, hand positions and motion in the deployed view. Keep both
   successful and missed detections. Include people holding phones, pens, scissors
   and other confusers, plus empty-room and office-object scenes.
4. A real knife remains a positive knife label even when being used normally;
   do not label kitchen use as a negative merely because it is not threatening.
   Review ambiguous images rather than forcing a label. The probable hold in
   `frame-0004` from the earlier review must be checked by a human.
5. Store images by recording session. Give every clip/burst a session/video id
   and near-duplicate group before splitting. Keep an entire session in one split;
   adjacent frames must not appear in both training and evaluation.

Try SD and `IMOU_STREAM_QUALITY=hd` on matched situations after verifying the
camera is online. Check actual decoded dimensions, playback, stalls, bandwidth
and latency. Media HTTP 200 alone does not prove fresh decoded video. The main
stream's higher resolution may help small objects, but it does not guarantee
that the model recognises the office-camera blade.

## Compare candidates

- Keep the published v2 as the baseline. Choose each candidate's threshold using
  validation at a comparable false-knife rate; then lock the thresholds.
- Use the known missed frames as a debug/regression set. They are already exposed
  to development and cannot also serve as an independent final test.
- Final evaluation must include unseen recording sessions. Report knife box
  precision/recall separately from complete alert results: detected hold events,
  missed holds, time to alert and false alerts per hour.
- Follow the reviewed manifest contract in
  [datasets/golden-cctv/README.md](../datasets/golden-cctv/README.md). The Python
  prediction capture defaults to the model manifest threshold (0.20 for v2).
  Capture below the lowest validation threshold if sweeping; filtering boxes at
  a higher floor prevents later recovery of those predictions.
- Python single-frame capture does not reproduce the browser's person crops,
  scan confirmation, person association or alert timers. Verify the complete
  browser pipeline separately. Candidate ONNX weights must load with the correct
  SHA-256 and return fresh results within the worker's 1.5-second evidence limit.

`python -m training.evaluate_cctv_knife --manifest <reviewed.jsonl>` also reads
the shipped manifest threshold. It uses the ONNX model's static input size,
960px frame-width limit, grey 0x72 letterbox and shared production decoder/NMS;
predictions are mapped back to the original media pixels before IoU matching.
Its report explicitly says `full_frame_detector_only`, records model/manifest
hashes and never certifies camera alert accuracy. The former hardcoded 0.45,
640px Ultralytics route did not measure the current knife-v2 operating point.

Training and production model replacement require labelled footage and a scored
candidate. No new accuracy percentage follows from the capture/evaluation fixes.

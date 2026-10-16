# Local two-model knife experiment

This is an explicitly selected development tool. The shipped dashboard manifest
and its WASM knife worker are unchanged. It does not send Telegram messages,
access an Imou stream, or publish weights.

The selected image profile runs YOLO11m at 512px and YOLO11s at 640px on the same
full frame, at confidence0.20 for both. The shared production decoder merges
the outputs with IoS NMS0.45. On development VAL it finds497/610 positive
images (81.48%), with false knives on10/538 negative images (1.86%). Box recall
is78.83%, which is a different metric. VAL selected the profile; independent
TEST must be reported separately. VAL lacks positive lab images, so the legacy
promotion gate remains DATA_GAP. The fixed independent TEST subsequently found
585/955 positive images (61.26%), with false knives on13/187 negatives (6.95%).
Box precision/recall are66.56%/59.66%. **The >80% goal failed on TEST.**
Do not promote this profile or cite its development VAL as independent accuracy.

`KnifeWorkerClient` accepts an optional fourth `KnifeEnsembleExperiment`
argument. Only that argument selects `knife-webgpu-worker.ts`; ordinary callers
continue to use `knife-worker.ts`. Every selected weight must pass SHA-256 verification.
The explicit AMD argument may omit `auxiliary` to measure a single model in
the same private worker. The local JSON profile may likewise omit `auxiliary`.
This is a separate measured profile; it does not inherit the ensemble's scores.
Set `"backend": "wasm"` in a single-model local profile to verify the default
isolated worker and production ROI planner. Omitting it retains the explicit
private-WebGPU experiment. Main COCO uses the measured AMD adapter in either
local diagnostic. The frozen student/interim-release evidence is recorded in
`reports/knife-v4/README.md`; its research false-image gate remains failed.
The CLI requires an explicit finite threshold in the profile and records it in
the profile hash. Use the candidate's frozen validation-selected threshold;
the historical two-model experiment above remains0.20/0.20.
The experiment refuses a GPU vendor other than the measured AMD adapter,
multi-class outputs, nonfinite data, and a crop other than the full frame.
The two sessions live in one private worker realm, separate from main COCO's
ORT heap. Unsupported adapters report the knife detector unavailable.

The browser tool runs the real primary COCO model, decoder and posture helper.
Primary COCO is scheduled at most twice a second; its person/phone observations
expire after1000ms. The knife client retains the700ms minimum interval and
1500ms maximum evidence age. The normal two-of-three scan confirmation and
1200ms knife-holder hold apply. Pose hand inference is not included.

Run from the repository root with installed Node dependencies:

```powershell
node scripts/knife-browser-diagnostic/server.mjs PROFILE.json VIDEO.mp4 OUTPUT_DIR
```

Open the run-specific localhost URL printed by the server in the foreground and keep only one active diagnostic
page. A server lease prevents concurrent pages from running the benchmark.
The local profile contains no secrets:

```json
{
  "threshold": 0.2,
  "primary": {
    "modelPath": "PATH_TO_M512.onnx",
    "sha256": "0c91df33950f800f805eeb4b6f102b80b1bb9baa352b887af0a323c4dd2444bb",
    "inputSize": 512
  },
  "auxiliary": {
    "modelPath": "PATH_TO_S640.onnx",
    "sha256": "281108e1f5a22b70eceae22b5b7a74fb84a321550fdb4b1ead830413f5586693",
    "inputSize": 640
  },
  "coco": {
    "modelPath": "public/models/coco/model.onnx",
    "sha256": "PUT_THE_ACTUAL_COCO_FILE_SHA256_HERE",
    "inputSize": 640
  }
}
```

Relative model paths resolve against the profile file's directory. The CLI
checks hashes before serving the page; the browser checks them before loading.
It binds127.0.0.1 only. Each saved receipt records model/video/source hashes,
actual raw and accepted worker timings, COCO timings, visibility, frame
observations, decisions and the displayed banner. Cold/stale scans are retained
in the raw trace and rejected by the client. A visible banner is local alert
evidence, not proof of external notification delivery or camera accuracy.

Earlier staged-video measurements with replayed COCO are hybrid evidence.
Live concurrent COCO measurements have a distinct scope. Native CPU, browser
WASM, isolated WebGPU and concurrent WebGPU costs must not be mixed. CPU
validation or another active page can materially change browser latency;
finish that work before measuring the final runtime.

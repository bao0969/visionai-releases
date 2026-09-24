# Dashboard stability mode

Status: enabled by default in production.

The live camera, Imou playback, browser inference, alert history, alert delivery,
intrusion/crowd rules and bounded runtime telemetry remain enabled. The following
optional modules do not mount, call their APIs, start timers or collect samples
unless explicitly enabled:

| Module | Deployment flag |
|---|---|
| Active Learning collector and review queue | `NEXT_PUBLIC_VISIONAI_ACTIVE_LEARNING=true` |
| Model Lab | `NEXT_PUBLIC_VISIONAI_MODEL_LAB=true` |
| Video Search and legacy-event import | `NEXT_PUBLIC_VISIONAI_VIDEO_SEARCH=true` |
| Voice AI / Voice PTZ panel | `NEXT_PUBLIC_VISIONAI_VOICE_AI=true` |
| ESP32 Wi-Fi Sensing | `NEXT_PUBLIC_VISIONAI_WIFI_SENSING=true` |

These are public boolean switches, not secrets. The corresponding APIs remain
authenticated and deployed so old data is not deleted and a module can be tested
without a migration. With the UI flag off, the production dashboard never calls
those endpoints.

VisionAI Mobile is a separate optional Electron HTTPS gateway. It is disabled by
`VISIONAI_MOBILE_ENABLED=false` and does not follow the hosted dashboard flag.
Enabling it requires a trusted TLS certificate, a strong private token, explicit
view and PTZ camera ID allowlists, and `VOICE_PTZ_ENABLED=true` for movement.
See `mobile/README.md`. The hosted Vercel application has no mobile PTZ route.

Desktop microphone Voice PTZ also requires server flags `VOICE_AI_ENABLED=true`
and `VOICE_PTZ_ENABLED=true`, a server-only `OPENAI_API_KEY`, and the per-camera
Voice PTZ switch in the panel. The panel remains hidden until
`NEXT_PUBLIC_VISIONAI_VOICE_AI=true`. Audio transcribes on the configured web
backend; camera movement still executes only through Electron IPC. See
`docs/operations/voice-ptz.md` for setup and physical validation.

## Re-enable safely

Enable only one flag per deployment. For that module, verify:

1. dashboard startup and camera start still succeed;
2. no new operator-facing error appears before the module is used;
3. model-load time, inference p95, HLS reconnect count and dropped-frame count do
   not regress during a two-hour camera run;
4. its API returns no unexpected 4xx/5xx and its storage remains within retention;
5. disabling the flag and redeploying removes the module without data loss.

Do not enable all flags together as a smoke test. That would make a regression
impossible to attribute and defeat the reason stability mode exists.

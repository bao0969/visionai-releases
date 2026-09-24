# Desktop Voice PTZ setup and acceptance

VisionAI Desktop captures the **PC microphone**, not camera RTSP audio. WebAudio
produces PCM16 mono at the real `AudioContext.sampleRate` (normally 44.1 or
48 kHz), and the VAD ends an utterance after configured silence or 15 seconds.
The renderer builds a WAV in memory; `/api/voice/transcribe` accepts only a
valid WAV up to 5 MiB from an authenticated same-origin session. It sends it to
OpenAI transcription from the server, with a 20-second timeout. Neither raw
audio nor the API key is persisted in the renderer or mobile app. The endpoint
returns the final transcript; `/api/voice/query` applies wake phrase or push to
talk activation and the existing VoiceAgent. PTZ actions run through Electron
preload and `PtzService`, retaining ONVIF capability checks and timed stop.
For `gpt-transcribe`, the multipart request uses `languages[]=vi` (or the
configured language) and never sends singular `language`. The supported legacy
transcription models use singular `language` instead. Unknown model IDs fail
closed before making a request.

## Configuration

Set the following **on the web backend used by Electron** and redeploy. Keep the
key in the server's environment, never in a `NEXT_PUBLIC_` variable:

```env
NEXT_PUBLIC_VISIONAI_VOICE_AI=true
VOICE_AI_ENABLED=true
VOICE_PTZ_ENABLED=true
VOICE_STT_PROVIDER=openai
VOICE_STT_MODEL=gpt-transcribe
VOICE_STT_LANGUAGE=vi
OPENAI_API_KEY=<server-only-key>
```

The flags stay false in the default production stability mode. The operator
must then enable Voice AI and Voice PTZ for each camera in the desktop panel.
Use a camera saved with ONVIF host/credentials. An RTSP-only camera can display
video but cannot move until it is added/configured through ONVIF. Test manual
PTZ first. The Electron desktop must have microphone permission in Windows.

Push to talk uses the **Bắt đầu nói / Dừng nghe** button and needs no wake
phrase. Wake phrase mode starts continuous VAD listening only after the operator
clicks **Bắt đầu nghe wake phrase**; say “AI quay sang trái”, for example.
Identical finalized movement transcripts are suppressed for two seconds;
interim results are never sent to PTZ. STOP remains available. TTS and camera
speaker talkback are not required and the panel labels TTS unavailable.

The web page outside Electron can still query event history as text when the
feature is enabled, but it has no PTZ bridge. The panel explicitly marks PTZ
as Desktop only. Camera credentials remain inside Electron. For mobile viewing
and phone voice PTZ, use `mobile/README.md`; its opt-in HTTPS gateway is separate.

## Physical acceptance checklist

1. Open Electron, select an ONVIF camera and confirm capability and preset
   status. Test Left, Right, Up, Down, Zoom In/Out if supported, then STOP.
2. Enable the three deployment flags above plus both per-camera switches.
   Test the PC microphone and start the chosen listening mode.
3. Speak “AI quay sang phải”; confirm a real transcript, `camera.pan_right`, one
   Electron IPC call and one physical movement. Repeat with left, up, down,
   zoom, home and STOP. Check no movement when silent.
4. Disable `VOICE_PTZ_ENABLED`, then the per-camera switch separately. Confirm
   movement is denied in both cases and STOP remains available.
5. Verify permission denial, disconnected microphone, STT outage, RTSP-only
   camera, unsupported zoom and browser-only page show useful errors.

No physical camera, microphone or live STT key was present for automated code
verification, so real movement and actual Vietnamese recognition remain
unverified until this checklist is run on the deployment.

## Optional live OpenAI STT smoke

Record a **real spoken** short (0.25–15 s) PCM16 mono WAV privately. Do not
commit it. From a shell with `OPENAI_API_KEY` available only to that process,
set `VOICE_STT_SMOKE_WAV` to its path and `VISIONAI_LIVE_STT_SMOKE=1`, then run
`pnpm smoke:stt:live`. The script makes one billable transcription request and
reports only whether it received a non-empty transcript; it does not print the
recording, path, key, or transcript. It is not part of CI. Without a real key and
spoken fixture, the status is **LIVE OPENAI STT NOT VERIFIED**.

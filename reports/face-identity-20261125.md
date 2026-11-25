# Known-person recognition: face, continuity and clothing — 2026-11-25

Owner request: enrol a face once; afterwards recognise that person's actions even
when the face is not visible, using other body features; when they do something
that raises an alert, send a notification saying who, on which camera and when,
to the owner's Messenger ("Vision"). The repository had no face feature on any
pushed branch; Codex's 2026-11-24 work was not pushed and not reachable from this
cloud session, so this was built from `main`.

## What it does

1. **Enrolment** (dashboard panel "Người quen"): name, an explicit consent
   checkbox (recorded with its time), and face samples from the live camera or an
   uploaded photo. The browser computes the embeddings; only those reach the
   server (`/api/known-people`, Turso/SQLite, at most 30 people x 12 samples).
   No photo is stored. Deleting a person deletes every sample.
2. **Face** (`app/face-worker.ts`, own WASM runtime): for up to three tracked
   people per run (~every 0.7 s), YuNet looks in the top of each person box,
   the face is aligned on five landmarks and SFace gives a 128-d embedding.
   Faces under 28 source pixels or turned away are not used.
   `lib/ai/person-identity.ts` names a track only after **two agreeing matches
   within 10 s**, each at cosine >= 0.40 and >= 0.05 ahead of every other enrolled
   person; a conflicting match withdraws the name. Three clear faces matching no
   one mark the track **người lạ**.
3. **Continuity** (no face needed): when a face-named track is lost (occlusion,
   turning away out of the detector, tracker reset) and a new track appears within
   8 s, within 1.5 body heights of where it vanished, with similar clothing (or no
   clothing sample to contradict it), the name carries over as "theo dõi liên tục".
   Not if that person is already on another track, or two named people vanished
   at the same spot with clothes too alike to tell apart.
4. **Clothing** (`lib/ai/appearance.ts`): colour histograms sampled on the body
   itself (inside the shoulder-hip quadrilateral and along thighs and shins from
   the pose skeleton; box fractions otherwise), remembered for 12 h for people
   named by face. A later track that only matches clothing is reported as
   **"có thể là An (giống trang phục 94%, chưa thấy mặt)"**, never as a fact.
5. **Alerts**: the existing behaviours (knife holder, intrusion, phone at desk,
   crowd, camera quality) are unchanged. An alert on a named track gets the name
   and method appended to its label and history; danger alerts always notify, and
   warnings notify when they name someone (known or stranger). Telegram and the new
   **Messenger** channel receive `Người: …`, `Camera: …`, `Thời gian: dd/mm/yyyy hh:mm:ss`.
6. **Falls by a recognised person**: the fall/running trial panel and video
   labels now show the person's name. An opt-in box "Gửi cảnh báo khi nghi té
   ngã (thử nghiệm)" (off by default, remembered per browser) turns each trial
   fall event into a danger alert labelled "thử nghiệm, cần kiểm tra", with the
   name when known, through the same history/Telegram/Messenger path. The trial
   is still not a BehaviorKind; its replay numbers (13/23 test falls caught,
   2/81 false clips) are in `reports/fall-transition-20261125.md`. Browser: the
   CAUCAFall backwards-fall clip produced one alert per loop; a sit-down clip
   produced none.

## Measurements

**Face (LFW, 6,000 pairs, 10-fold).** OpenCV's own YuNet+SFace: 99.42%. The
shipped TypeScript pipeline (letterboxed 640 detection, our alignment, ONNX
Runtime Web WASM): **99.45%**; at the runtime threshold 0.40, **0 of 3,000**
different-person pairs accepted and 1.7% of same-person pairs rejected (per frame;
two agreeing frames are then required). LFW is news photographs, mostly frontal
and well lit: CCTV faces are smaller, blurrier and turned, and **no measurement
on the owner's camera exists yet**. Alignment and input layout match OpenCV's
`FaceRecognizerSF` to cosine > 0.995 (`tests/fixtures/face-parity.json`,
synthetic images, no real faces committed).

**Small faces (LFW, CCTV-like).** One side of each pair shrunk so the face is
24-80 px wide, JPEG q60, then upscaled into the detector as the worker does;
the other side is the full-size enrolment photo. 3,000 pairs per size:

| face width | different people accepted at 0.40 | same person missed at 0.40 |
|---:|---:|---:|
| 24 px | 0 | 27.5% |
| 32 px | 0 | 8.4% |
| 40 px | 0 | 3.5% |
| 56 px | 0 | 2.5% |
| 80 px | 0 | 2.2% |

Small faces delay a name; they did not produce a wrong one. The worker's
minimum face is therefore 24 source pixels (`lfw-small-faces.json`).

**Clothing (GMDCSA-24, 153 clips, 4 people).** Gallery = one clip per person
seen with a face; probe = every other clip without a face; 20 draws. With colour
alone, wrong names are frequent because these four men wear similar dark clothes
and change clothes between sessions:

| threshold / margin | right | wrong | abstained (of 3,040) |
|---|---:|---:|---:|
| 0.86 / 0.06 | 706 | 393 | 1,941 |
| 0.92 / 0.15 | 315 | 91 | 2,634 |
| **0.94 / 0.15 (shipped)** | **231** | **40** | 2,769 |
| 0.96 / 0.15 | 119 | 19 | 2,902 |

At the shipped operating point about 85% of the guesses name the right person,
which is why clothing-only results are worded "có thể là". The continuity
handoff is covered by unit tests only; it has not been measured on footage.

**Browser (headless Chromium, production build, fake webcam).** Enrolled one
LFW photo of George W. Bush by upload; a video of six other photos of him was
named "George (khuôn mặt)" from the second scan; a video of Colin Powell was
never named George and was marked "người lạ". No page errors. 170-550 ms per
scan on the container CPU. Plumbing evidence, not accuracy.

## Limits and privacy

- Face embeddings are biometric personal data. Enrol only people who agreed;
  the consent checkbox and time are stored. Only an authenticated session can
  read or change the list; responses are `no-store`.
- Clothing changes, uniforms and similar dark clothes defeat appearance; heavy
  occlusion and tiny distant faces defeat the face path. "Người lạ" means a clear
  face that matched nobody, not an intruder verdict.
- Messenger only allows a Page to message someone within 24 h of their last
  message to it; outside that window the send is refused (`window-closed`) and
  Telegram remains the dependable channel. No real Messenger delivery was tested
  here (no Page token in this environment).
- The 38.7 MB SFace model is downloaded only when someone is enrolled (or on the
  first enrolment capture), then cached.

## Configuration

Messenger (the owner's Facebook Page "Vision"): `MESSENGER_PAGE_ACCESS_TOKEN`,
`MESSENGER_APP_SECRET` and `MESSENGER_VERIFY_TOKEN` on the server, the webhook
`/api/messenger/webhook` declared in the Meta app, then pairing from the
dashboard panel by messaging a one-time code to the Page (step by step in
`docs/messenger-setup.md`). The panel shows when the 24 h window closes and can
send a test message. `MESSENGER_RECIPIENT_ID` still fixes a recipient directly. `VISIONAI_KNOWN_PEOPLE_DB` overrides the local SQLite
path; deployments use Turso like the other stores (`pnpm doctor:turso` migrates it).

Receipt: `face-identity-20261125/verification.json`.

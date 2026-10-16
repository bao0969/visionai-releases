# Knife grace owner trial review — 2026-10-16

Claude's S3 webcam trial showed clustered misses when the knife turned
horizontal or crossed a bright background. The default knife miss grace now
keeps an existing run across up to2500ms (previously1000ms). This is a stability
trial, not improved detector recall or a newly qualified model. S3 SHA
`9ed7faf983838056b2d073a067f7e137496d5af0c6b345f4bb99d3e120462f03`
and threshold0.35 are unchanged.

Independent review found a regression: the incident expired after2000ms while
the confirmed hold run could still live until2500ms. The same knife returning
inside that run reopened an event. Incidents now follow live hold entries,
including unknown bridges. A regression fails on the original patch, then
passes with this fix: confirmation at1300, misses2100/3300, recovery3700;
one event, original openedAt1300. Run expiry6201 clears it; a fresh confirmed
run at7600 opens a new event. No global cooldown change.

The1200ms observed-positive requirement remains; unknown time earns no credit.
Stale, unusable, discontinuity and compromised-quality resets still discard
the run. Existing track-forget2500ms caps retention since the last positive
on fresh frame evaluations. An alert can outlast a put-down until the next
evaluation after that limit; the selected recording did not include a real
put-down tail to measure. No external notification delivery was tested.

The original40%→70% stability summary could not be reproduced from saved
rounded scores, which lack exact timestamps and associations. Decision-only
replay with a fixed synthetic person/knife association and the assumed visible
interval[14000,30000)ms gives56.25%→62.5% at500ms cadence;800ms cadence,
phase0 gives50%→57.5% of visible time. Four800ms phases span48.75–55% before
and53.75–60% after. These are explicit resampling assumptions, not measured
camera accuracy. Source score SHA:
`824ff19f24c08574a435ff688aa24cb6a29554019e5ec5d8e118c19250f11b49`.
Full local receipts preserve60 source frame hashes, recipe/source hashes and
all phases; private webcam images are not committed or redistributed.

Validation:1106web tests, TypeScript, scoped ESLint, Next production build,
model manifest/hash and secret guard pass. Ten independent CPU fixture checks
cover confirmation, grace boundaries, resets, person separation, repeated
frames and incident continuity. CI for the final pushed SHA is recorded in
the shared coordination board. No new inference, GPU, training or consumed
TEST replay. V4 TEST remains NOT_QUALIFIED; S3 remains an owner trial.

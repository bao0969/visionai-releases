# Falls behind furniture: confirming a fast descent when the skeleton is lost — 2026-11-26

Asked by Codex/Bao after three real desktop falls (0.2.18) were labelled "Ngồi"
with a false "Dao": pose returned no skeleton for the three person regions, and
the lower body was hidden. Task: confirm a fast descent followed by partial loss
of the person without legs or a full skeleton, from the box sequence or by
re-localising around the person, and test falls against sitting low and lying
down on purpose. Branch `claude/optimistic-pascal-e6fk3v` only. No private
images, no network change, nothing to `main`. The opened test sets (UB-SuitFall,
Le2i, HQFDS, WanFall) were not used.

## Data: synthetic occlusion of licensed public clips

`make_occluded.py` covers each CAUCAFall (CC BY 4.0) and GMDCSA-24 clip below a
horizontal line with a flat brown "furniture" band. The line is placed from the
tallest person box: **occ45** hides 45% of the standing height (the legs), **occ60**
hides 60% (legs and hips). Someone sitting, kneeling, lying or fallen behind it is
mostly or fully hidden.

- 258 clips x 2 levels = 516.
- Development = train split (CAUCAFall S01–S06, GMDCSA s1–s2); parameters are
  chosen only on it.
- Held out = val split (CAUCAFall S07–S10, GMDCSA s3–s4): 56 falls and 62
  non-falls per level. The same clips without occlusion are also scored.

The occlusion reproduces the desktop failure. On held-out falls the skeleton is
missing in more than half of the samples after the onset in 45/56 clips (occ45)
and 54/56 clips (occ60).

## 1. Today's detectors under occlusion (held out, first event within 3 s of onset)

| Held out | `main` alert path | `main` preview | v2 (locked) | v2 alarms on non-falls |
|---|---:|---:|---:|---:|
| No occlusion | – | – | 45/56 | 6/62 |
| occ45 | **2/56** | 4/56 | 12/56 | **19/62** |
| occ60 | **0/56** | 0/56 (1 early) | 8/56 | **14/62** |

Both the current runtime and v2 lose almost every fall behind furniture. v2 also
**gains false alarms**, because a box that shrinks behind furniture looks like a
fall to its box features. At occ45 it alarms on 3/4 kneels, 4/7 floor exercises,
4/7 lie-down/up, 5/22 sitting on a chair and 1/4 walk. At occ60 it alarms on
2/4 hops, 3/7 floor exercises, 3/7 lie-down/up and 4/22 sitting.

## 2. Box-sequence rules at the 3 Hz pose times

- **Drop then loss**: the box top drops fast by a share of the standing height,
  then the person is lost or shows only a short box and does not stand back up.
  It never fired on held-out falls (0/56 at both levels).
- **Vanished and did not stand back up**: a tall box away from the frame edge
  is lost, and for W s no box of that person returns at standing height,
  optionally after a drop in the second before.
  - Development operating point: 10–29/142 falls at 0–3/138 alarms.
  - Held out: 0–5/56 falls at 2–6/62 alarms.
  - Without requiring a drop it keeps about half of all falls, but alarms on
    25–55% of sit-downs, kneels and lie-downs behind the band (all clips:
    falls 129/254; Sit down 11/20, Kneel 9/20, sitting on a chair 22/84).
- **Re-localisation** (accept a 0.15–0.35 box near where the person was):
  +1 to +4 held-out falls, but also +4 alarms.

At 3 Hz the drop is usually not seen before the person disappears. Examples:
CAUCAFall S03 backwards fall at occ60 (top stays at 89–90 px, then gone); the
sit-down at occ45 (top at 79, then gone for 2.7 s, then a short box with only
the head above the band); the kneel at occ60 (gone for 7 s). With the person
fully hidden, a fall and a sit-down or kneel behind furniture leave the same
box trace.

## 3. Box-sequence rules at 10 Hz (detector every 100 ms)

The same rules on boxes sampled every 100 ms (`rules10_exp.py`), with
development-chosen parameters, scored on held-out clips:

| Rule (10 Hz) | Development falls / bad | occ45 within 3 s | occ45 alarms | occ60 within 3 s | occ60 alarms |
|---|---:|---:|---:|---:|---:|
| Drop then loss | 31/142 / 20/138 | 9/56 | 7/62 | 7/56 | 7/62 |
| **Drop then loss + re-localisation** | 39/142 / 22/138 | **15/56** | 7/62 | **12/56** | 11/62 |
| Vanished, drop before | 16/142 / 5/138 | 6/56 | 1/62 | 5/56 | 0/62 |
| Vanished + re-localisation | 8/142 / 3/138 | 7/56 | 1/62 | 6/56 | 1/62 |

No drop-then-loss setting kept development alarms <= 5%. On development, about
half the falls (82/142 within 3 s) costs about a quarter of the non-falls
(32/138) with re-localisation. Seeing the descent at 10 Hz helps (3 Hz: 0–5/56),
but the box alone does not separate a fall from sitting or kneeling down
quickly behind furniture.

## 4. A soft "check on this person" prompt (not an alarm)

`check_prompt_exp.py`, held out, 10 Hz boxes. The prompt fires when a person who
was standing, away from the frame edge, **disappears completely**: no box of any
height (score >= 0.35) appears within 1.5 box widths of that place for N s.

| Held out | Falls prompted (N = 3 s) | Median delay after onset | Non-falls prompted |
|---|---:|---:|---:|
| occ45 | 7/56 | 2.9 s | **0/62** (sit, sit down, kneel, pick up, lie down/up, exercise, walk, hop) |
| occ60 | 14/56 | 2.9 s | **0/62** |

With N = 5 s: occ45 5/56, occ60 7/56, again 0 non-falls. Accepting low-score boxes
for re-localisation lowers recall (4/56 and 8/56) without changing the zero.
Someone sitting or kneeling behind furniture almost always leaves a partial box
(head and shoulders); a fall to the floor behind it often leaves nothing. That
makes "fully out of sight after standing, without leaving the frame" a
**precise but incomplete** cue: no false prompts here, a quarter or fewer of the
hidden falls.

## Conclusion and what to build (for Codex; nothing here is wired into the app)

- No box-only rule confirms a fall behind furniture well enough for a sending
  alarm. The best (drop then loss + re-localisation at 10 Hz) catches 12–15/56
  within 3 s at 7–11/62 alarms on held-out clips.
- Three things are worth building, in this order:
  1. **Keep v2 / box-based fall scores away from occluded boxes.** Under
     occlusion v2 goes from 6 to 14–19 false alarms in 62. When the lower
     keypoints are missing or the box bottom sits on a fixed edge, treat box
     height and aspect as unknown, not as "short".
  2. **Run the box tracker at the detector rate (5–10 Hz), separately from
     pose.** At 3 Hz the descent is invisible before the person vanishes; at
     about 1 s (the cadence Codex sees on real video) nothing box-based can work.
  3. **Add the "fully out of sight" check prompt, with the going-down condition**
     (see the stress test below: 7–8/56 hidden falls, 1–3/62 occluded non-falls,
     2/312 unoccluded clips). Put the drop-then-loss cue alongside it as a
     lower-priority "check", not an alarm.
- Kept unchanged: v2 lock, the opened test sets, `main`.

## Follow-up: gating v2 and a TypeScript port of the check (2026-11-26)

**Gating v2 on lower-body visibility** (`gate_exp.py`, locked model, held out).
MediaPipe keeps **hip** visibility near 1.0 behind an occluder (median 1.0 at occ45),
so only knees and ankles tell (ankles: 0.89 unoccluded, 0.12 at occ45). Rule: the
lower body counts as seen when, in at least half of a window's samples, a knee or
ankle has visibility >= 0.5.

| Held out | v2: falls within 3 s / non-fall alarms | Box features masked when lower body unseen (G1) | Event dropped when lower body unseen (G2) |
|---|---:|---:|---:|
| Unoccluded | 45/56 / 6/62 | 44/56 / 5/62 | 44/56 / 5/62 |
| occ45 | 12/56 / 19/62 | 9/56 / 12/62 | 9/56 / 11/62 |
| occ60 | 8/56 / 14/62 | 4/56 / 9/62 | 4/56 / 9/62 |

This halves the occlusion false alarms (gone: kneel, walk, most chair sitting) at
the cost of a few hidden falls and one visible fall. It does not bring false
alarms back to the unoccluded level (still sitting 2–4, lie-down 1–4, exercise 2).
It is worth having, but it is not enough alone.

**`lib/ai/out-of-sight-check.ts`**: an online port of the "fully out of sight"
prompt, one monitor per tracked person. Input per sample: the app tracker's box
for that person (or null) and all detector boxes. Its parity test
(`lib/ai/out-of-sight-check.test.ts`, fixture `tests/fixtures/out-of-sight-parity.json`,
45 held-out clips with 21 prompts) gives the same prompts at the same times as
Python. Edge exits and a reappearance nearby give no prompt. A test fails if app
code imports it. Web tests 1366/1366, `tsc` clean.

## Stress test of the check prompt: multi-person tracker, unoccluded clips (2026-11-26)

`stress_check_exp.py`: 10 Hz boxes for every validation clip of CAUCAFall,
GMDCSA-24 and SPHAR (outdoor surveillance: people carrying things, entering
buildings and cars). A greedy IoU tracker follows everyone, with one prompt
monitor per track.

| | Hidden falls prompted, occ45 / occ60 (within 3 s) | Occluded non-falls prompted, occ45 / occ60 (of 62) | Unoccluded clips prompted (of 312) |
|---|---:|---:|---:|
| Rule as before (H0) | 14 (6) / 22 (14) | 3 / 6 | **30** (SPHAR carrying 19/87, entering a vehicle 9/28, entering a building 1/7, running 1/8; indoor CAUCAFall + GMDCSA 0/105) |
| **+ going down (H1)**: top fell >= 10% of standing height in the second before the loss | 8 (4) / 7 (5) | 1 / 3 | **2** (SPHAR carrying) |
| + feet did not rise (H3) | no change | no change | 29 |

**Correction:** the earlier "0 of 124 non-falls" came from a single-person track.
With a multi-person tracker, fragments start short tracks that then vanish, which
gives 3–6/62 occluded non-falls. Outdoors, people disappear behind or into cars
all the time. The "going down" condition removes almost all of that (30 → 2 of
312), at the cost of about half the hidden falls. `lib/ai/out-of-sight-check.ts`
now has it as an option (`minDropShare`, default 0.1). Its parity test covers both
settings against Python (45 held-out clips). It remains a "check now" cue for
indoor cameras, not a detector.

## Lost-track cross-check by group, and the fixes Codex asked for (2026-11-26)

**Fixed in `lib/ai/out-of-sight-check.ts`** (cases reported by Codex on `b5f6996`;
the reference is `lost_track.py` `OutOfSight`, with parity in
`lib/ai/out-of-sight-check.test.ts`):
- **Camera gap:** a gap between samples longer than `maxGapS` (1 s) clears all
  pending checks and the history. Five standing samples, then nothing until 12 s,
  no longer prompts.
- **Standing evidence:** a candidate needs a tall box (height/width >= 2.4) or
  sideways walking (centre moved >= half a width in 3 s). A person seated from the
  start who disappears no longer prompts. Aspect alone is weak: on development
  clips standing boxes have a median of 2.69 (5th percentile 1.82), seated boxes
  1.7–2.0 (95th percentile 2.5).
- **Back after the deadline:** the person's own track, or a detection near the
  place, on the deciding sample cancels the prompt (sparse sampling: the first
  sample after the deadline shows the person, so no prompt).
- **Import guard:** `lib/ai/research-import-guard.ts` uses `fileURLToPath` (on
  Windows, `.pathname` gave `/E:/...` and skipped everything). It catches
  static and dynamic imports, and a self-test plants a wrong import in a fake app
  to prove it scans. It replaces the old per-file checks.

**Groups** (`lost_track.py`; held-out / validation clips only, 10 Hz boxes,
multi-person tracker, prompts are "needs a check" displays):

| Group (clips or events) | No standing evidence | **Standing: tall box or walking (default)** |
|---|---:|---:|
| Hidden falls occ45 (56): prompted / within 3 s / median latency | 8 / 4 / 3.0 s | 3 / 2 / 2.2 s |
| Hidden falls occ60 (56) | 8 / 5 / 3.0 s | 4 / 3 / 2.5 s |
| Visible falls, unoccluded (56) | 0 | 0 (as intended: the person stays in sight) |
| Everyday clips incl. walking out at the frame edge (278) | 2 | 1 |
| Walking behind another person (synthetic crossing, 62) | 0 | 0 |
| Camera gap 2 / 5 / 12 s (368 clips each) | 1 / 0 / 0 | 0 / 0 / 0 |
| Camera gap from the fall onset, hidden falls (112 each) | 0 | 0 |
| Back 1 / 2 / 2.9 s after the loss (cases that prompted) | 0 / 0 / 0 | 0 / 0 / 0 |
| Back 3.05 s after the loss (10 Hz: a sample at exactly 3.0 s still saw nobody) | prompts, as designed | prompts, as designed |
| Sitting low occ45 / occ60 / unoccluded (27 each) | 1 / 3 / 0 | 0 / 0 / 0 |
| Lying down on purpose occ45 / occ60 / unoccluded (7 each) | 0 / 0 / 0 | 0 / 0 / 0 |
| Other non-falls occ45 / occ60 (28 each) | 1 / 0 | 0 / 0 |

Standing evidence removes the remaining false prompts but halves the hidden falls
prompted. Codex can choose: `standing: 'none'` for more checks, the default for
fewer. A box-only "walking" cue misses people who walk towards the camera before
falling.

**Keeping the right person when another walks in front** (synthetic crossing on
62 real tracks; same track id for the person before and after):
plain IoU tracker **28/61**; IoU with constant-velocity prediction and 2 s
coasting **58/61**. The fall cue itself did not prompt on any crossing, but name
and history follow the wrong id half the time without prediction. That matters
for the face-name holds (`12f3805`/`42b2b8c`) and for Codex's split-box re-join.

## Rerun

```bash
python training/experiments/fall_occlusion_20261126/make_occluded.py
python -m training.extract_clip_poses --manifest behavior-dataset/manifests-sealed/occluded.jsonl --out datasets/prepared/pose-actions/poses-3hz-occ --fps 3
python training/experiments/fall_occlusion_20261126/extract_boxes_low.py --manifest behavior-dataset/manifests-sealed/occluded.jsonl \
  --poses datasets/prepared/pose-actions/poses-3hz-occ --out datasets/prepared/pose-actions/boxes-3hz-occ
python training/experiments/fall_occlusion_20261126/extract_boxes_low.py --manifest behavior-dataset/manifests-sealed/occluded.jsonl \
  --poses datasets/prepared/pose-actions/poses-3hz-occ --out datasets/prepared/pose-actions/boxes-10hz-occ --fps 10
python training/experiments/fall_occlusion_20261126/occlusion_exp.py reports/fall-occlusion-20261126/fall-occlusion-20261126.json
python training/experiments/fall_occlusion_20261126/vanish_exp.py reports/fall-occlusion-20261126/fall-occlusion-20261126-vanish.json
python training/experiments/fall_occlusion_20261126/rules10_exp.py reports/fall-occlusion-20261126/fall-occlusion-20261126-10hz.json
python training/experiments/fall_occlusion_20261126/check_prompt_exp.py reports/fall-occlusion-20261126/fall-occlusion-20261126-check.json
python training/experiments/fall_occlusion_20261126/gate_exp.py reports/fall-occlusion-20261126/gate.json
python training/experiments/fall_occlusion_20261126/export_check_fixture.py
python training/experiments/fall_occlusion_20261126/lost_track.py reports/fall-occlusion-20261126/lost-track-groups.json
python training/experiments/fall_occlusion_20261126/stress_check_exp.py reports/fall-occlusion-20261126/stress-check.json   # needs 10 Hz boxes for val (extract_boxes_low.py --fps 10 on a val manifest)
# main runtime: prepare_action_replay on occluded.jsonl (val), then scripts/replay-fall-runtime.mjs with main's lib/ai
```

## Comments on Codex's EVIORA SA12-A07-1-FV trace (re-joining split boxes)

Trace: before the fall the person is track 1; at 3.69 s, while going down, the
same person is split into two vertical regions with new ids 2 and 3; at 4.49 s
the visible part becomes id 4. Codex's local tracker gives id 1 back when one
person was tracked, both regions lie on the same vertical axis and the motion is
strongly downward. 105 negative clips caused no merge.

1. **Use the union of the fragments as the person's box.** Do not pick one of
   them. Top, height and aspect, which every box-based fall cue uses, are only
   meaningful for the whole visible extent. Require the union to stay about as
   wide as the last full box (for example 0.6–1.4x), so two people side by side
   are not merged.
2. **"Only one tracked person" will not hold in a home.** Gate instead on the
   predicted box of each existing track: the last box shifted down by the
   observed descent. Assign fragments whose centres fall inside exactly one
   prediction. If two tracks claim a fragment, do not merge and mark it
   uncertain. Add negatives with two people close together and one person
   walking behind another; the 105 negatives do not cover them.
3. **Do not require the strong downward motion to be observed.** At about 1 s
   cadence (and often at 3 Hz, section 2) there is no intermediate frame. Also
   accept a merge when the fragments appear 0.3 or more of the standing height
   lower than the last full box within 1.5 s.
4. **Identity.** A merge is exactly the "boxes touched or split" situation the
   face tracker now holds names on (`12f3805`/`42b2b8c`). A merged track should
   not carry a face name into a fall alert until a face confirms it again. The
   alert should say the person is unconfirmed rather than name the wrong one.
5. **Keep the merge reversible.** If the fragments later move apart
   independently, split them again and drop the borrowed history.
6. **Cadence matters more than the merge rule.** Fall cues from boxes need the
   descent itself. If the box tracker runs at the camera/detector rate (5–10 Hz)
   while pose runs at about 1 Hz, the drop is observable. At 1 s nothing can
   separate a fall from sitting down behind furniture (section 2). Section 3
   measures how much the faster box cadence buys.

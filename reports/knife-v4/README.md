# Interim knife release requested by the owner — 2026-10-16

The owner requested merging the latest version into `main` now, with Claude
continuing the remaining improvements later. This interim decision accepts
the disclosed false-image shortfall. It does **not** turn the research result
into a passing qualification or a measured CCTV result.

The default knife asset is YOLO11s512, SHA-256
`8dc1f5edb28e448fa79f19870a6a8d77c2f7e88e207c8572857b906beab9a33e`,
37,867,856 bytes, threshold **0.35**, input `[1,3,512,512]`, output `[1,5,5376]`.
It runs in the existing isolated WASM worker. The cache version is bumped so
an old browser cache cannot silently use the previous knife-v2 weights.

| Frozen v4 measurement | Result |
|---|---:|
| VAL positives found at the selected threshold | 230/263 =87.45% |
| VAL negative images with boxes | 18/1197 =1.50% |
| TEST positives found | **419/461 =90.89%** |
| TEST named-video positives found | **180/188 =95.74%** |
| TEST negative images with boxes | **22/970 =2.27%** |
| TEST box precision / recall | 86.84% /89.38% |

**Research status: NOT_QUALIFIED.** The registered maximum was19 negative
images with boxes out of970 (2%);22 exceeds it. Both >80% recall gates pass.
The threshold was selected on VAL before the single locked TEST. No threshold
sweep, checkpoint change, or repeated TEST was used to produce this release.
Image false positives are not false alert events per camera-hour.

[TEST receipt](test-receipt.json), [VAL receipt](val-receipt.json) and
[independent saved-evidence audit](independent-test-audit.json) retain the
original records. The independent audit rehashed1431 image/label pairs and
all four model evidence files, then independently reproduced matching counts.
The earlier61.26% failed TEST is separate and remains archived.

The exact new model also produced a knife-holder danger event at4.933s in a
13.77s public development clip using live main COCO and a private AMD worker:
16 accepted scans P50/P95193/239ms, zero errors/restarts, one cold1683ms scan
rejected as stale. The hold was1300ms. [Browser receipt](private-amd-browser.json).
Those accepted-only timings exclude the cold scan. The default WASM path is
verified separately:18 accepted scans, P50/P95444/551ms, zero stale frames,
errors or restarts, knife-holder danger at5.433s and13.033s in the short clip.
It uses the default production ROI planner and unchanged freshness/hold rules.
[Default-WASM receipt](default-wasm-browser.json), [interim record](interim-release.json).
This clip is not the TEST video, company CCTV or external notification proof.

The update also merges Claude's phone-box verifier (keeps uncertain/other
crops, rejects confident purse/card/bill crops) and person containment dedup
0.8→0.95, with their regression tests. Authentication, rate limits, database
fail-closed behavior and evidence freshness are retained.

The [interim record](interim-release.json) records the owner's exception,
model/receipt hashes and runtime checks. The previous model hash was
`e664c528720a3c8a85c0caff76877023dfc6185c0bec155ff2934d439ba50d81`
at0.20. A model rollback must restore both the model and matching manifest and
use another asset-cache version. V5 hard-negative work is separate development;
it cannot retune or reopen the consumed v4 TEST.

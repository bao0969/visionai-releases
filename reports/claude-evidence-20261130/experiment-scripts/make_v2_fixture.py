"""Write tests/fixtures/action-features-v2-parity.json: validation windows (public research clips) with the
v2 features Python computes, covering v1-scorable windows, windows only the fall block scores (pose lost
after a drop), two tracked slots, and windows nobody can score."""
import json, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, r'E:\du-an'); sys.path.insert(0, str(Path(__file__).resolve().parent))
from training import pose_action_features as v1
from training import pose_action_features_v2 as v2
import proxy

clips = [json.loads(l) for l in proxy.REPLAY.open(encoding='utf-8')]
clips = [c for c in clips if c['split'] == 'val']
want = {'both': 6, 'fall_only': 5, 'two_slots': 3, 'none': 2}
got = {k: 0 for k in want}
out = []
for c in clips:
    kp, pr, t = proxy.clip_arrays(c)
    for i in range(4, len(t)):
        lo = int(np.searchsorted(t, t[i] - v1.WINDOW_S + 1e-9, side='right'))
        w = slice(lo, i + 1)
        f2 = v2.window_features_v2(kp[w], pr[w], t[w])
        f1 = v1.window_features(kp[w], pr[w], t[w])
        kind = 'none' if f2 is None else 'two_slots' if pr[w, 1].any() else 'fall_only' if f1 is None else 'both'
        if kind == 'fall_only' and pr[i].any():
            continue  # want pose actually missing at the window end
        if got[kind] >= want[kind] or (kind == 'none' and i - lo < 4):
            continue
        got[kind] += 1
        out.append({'sample_id': c['sample_id'], 'source': c['source'], 'truth': c['truth'], 'kind': kind,
                    'kp': kp[w].tolist(), 'present': pr[w].astype(int).tolist(), 't': t[w].tolist(),
                    'features': None if f2 is None else f2.tolist()})
        break  # at most one window per clip
    if got == want:
        break
print(got)
Path(r'E:\du-an\tests\fixtures\action-features-v2-parity.json').write_text(
    json.dumps({'schema': 'visionai.action_features_v2_fixture.v1', 'windows': out}), encoding='utf-8')

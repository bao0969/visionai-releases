"""Summarize diag.mjs output: why each timed fall was missed, and what fires on negatives.
Usage: python -X utf8 analyze.py diag.jsonl [deadline_s=3]"""
import collections, json, sys

path = sys.argv[1]
D = float(sys.argv[2]) if len(sys.argv) > 2 else 3.0
rows = [json.loads(l) for l in open(path, encoding='utf-8')]
thr = rows[0]['threshold']
reasons = collections.Counter()
detail = []
for r in rows:
    if r['truth'] != 'falling' or r['first_fall_s'] is None:
        continue
    o = r['first_fall_s']
    win = [s for s in r['series'] if o - 0.5 <= s[0] <= o + D]
    evs = [s[0] for s in r['series'] if s[5]]
    hit = any(o <= t <= o + D for t in evs)
    maxp = max([s[2] for s in win], default=0)
    present = sum(1 for s in win if s[1])
    checks = collections.Counter(s[3] for s in win if s[3])
    if hit:
        reason = 'HIT'
    elif not win or present == 0:
        reason = 'no_pose_in_window'
    elif any(t < o for t in evs) and not hit:
        reason = 'early_alarm_only'
    elif maxp < thr:
        reason = 'score_below_threshold'
    elif checks.get('Chưa thấy chuyển động ngã xuống'):
        reason = 'motion_gate'
    else:
        reason = 'other(' + ','.join(checks) + ')'
    reasons[reason] += 1
    late = [t - o for t in evs if t > o + D]
    detail.append((r['source'], r['sample_id'][:28], round(o, 2), reason, round(maxp, 3), present, len(win),
                   round(late[0], 2) if late else None, dict(checks)))
print('threshold', thr, 'timed positives', len(detail))
for k, v in reasons.most_common():
    print(f'  {k:28s} {v}')
print('by source:')
bs = collections.defaultdict(collections.Counter)
for d in detail:
    bs[d[0]][d[3]] += 1
for s, c in bs.items():
    print('  ', s, dict(c))
for d in sorted(detail, key=lambda x: x[3]):
    if d[3] != 'HIT':
        print('  ', d)
neg = [r for r in rows if r['truth'] != 'falling']
fa = [r for r in neg if any(s[5] for s in r['series'])]
print('negatives', len(neg), 'false-alarm clips', len(fa))
for r in fa:
    print('   FA', r['source'], r['truth'], r['sample_id'][:28], [s[0] for s in r['series'] if s[5]][:3])
pos_untimed = [r for r in rows if r['truth'] == 'falling' and r['first_fall_s'] is None]
print('untimed positives', len(pos_untimed), 'detected', sum(any(s[5] for s in r['series']) for r in pos_untimed),
      'no pose at all', sum(not any(s[1] for s in r['series']) for r in pos_untimed))

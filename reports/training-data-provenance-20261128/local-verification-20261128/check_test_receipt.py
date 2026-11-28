"""Cross-check reports/knife-v4/test-receipt.json per-image list against the v4 manifest TEST split.
Usage: python -I check_test_receipt.py <test-receipt.json> <split_manifest.json> <out_json>
"""
import json, sys

d = json.load(open(sys.argv[1], encoding='utf-8'))
m = json.load(open(sys.argv[2], encoding='utf-8'))
norm = lambda p: p.replace('\\', '/').lower()
test = {norm(r['image']): r for r in m['records'] if r['split'] == 'test'}
out = {}
for name in ('student', 'teacher'):
    r = d['models'][name]['result']
    pi = r['per_image']
    ims = {norm(p['image']) for p in pi}
    o = {'per_image': len(pi), 'in_manifest_test': len(ims & set(test)),
         'manifest_test_not_in_receipt': len(set(test) - ims), 'boxes': r['boxes'],
         'per_image_keys': list(pi[0].keys())}
    for k in pi[0]:
        if 'sha' in k:
            o['sha_field'] = k
            o['sha_matches_manifest'] = sum(1 for p in pi if test.get(norm(p['image']), {}).get('sha256') == p[k])
            break
    out[name] = o
json.dump(out, open(sys.argv[3], 'w', encoding='utf-8'), indent=1)
print(json.dumps(out, indent=1))

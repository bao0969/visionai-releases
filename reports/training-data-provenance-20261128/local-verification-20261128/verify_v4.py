"""Read-only verification of yolo-knife-reviewed-quarantine-v4 against its split_manifest.json.
Usage: python -I verify_v4.py <dataset_dir> <out_json>
Never writes into the dataset directory.
"""
import hashlib, json, os, sys
from collections import Counter, defaultdict

ds, out = sys.argv[1], sys.argv[2]

def sha(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for b in iter(lambda: f.read(1 << 20), b''):
            h.update(b)
    return h.hexdigest()

m = json.load(open(os.path.join(ds, 'split_manifest.json'), encoding='utf-8'))
recs = m['records']
lists = {}
for s in ('train', 'val', 'test'):
    with open(os.path.join(ds, s + '.txt'), encoding='utf-8') as f:
        lists[s] = [l.strip() for l in f if l.strip()]

res = {'manifest_records': len(recs), 'manifest_summary': m['summary'],
       'txt_counts': {s: len(v) for s, v in lists.items()}, 'splits': {}}
issues = defaultdict(list)
by_split = defaultdict(list)
for r in recs:
    by_split[r['split']].append(r)

for s, rs in by_split.items():
    st = Counter()
    man_imgs = [r['image'] for r in rs]
    st['records'] = len(rs)
    st['txt_matches_manifest_set'] = int(set(man_imgs) == set(lists.get(s, [])))
    st['txt_duplicates'] = len(lists.get(s, [])) - len(set(lists.get(s, [])))
    for r in rs:
        img, lab = r['image'], r['label']
        if not os.path.isfile(img):
            st['image_missing'] += 1; issues['image_missing'].append(img); continue
        st['image_present'] += 1
        if sha(img) == r['sha256']:
            st['image_sha_ok'] += 1
        else:
            st['image_sha_bad'] += 1; issues['image_sha_bad'].append(img)
        nbox = 0
        if os.path.isfile(lab):
            st['label_present'] += 1
            if r.get('label_sha256'):
                if sha(lab) == r['label_sha256']:
                    st['label_sha_ok'] += 1
                else:
                    st['label_sha_bad'] += 1; issues['label_sha_bad'].append(lab)
            with open(lab, encoding='utf-8') as f:
                rows = [l.split() for l in f if l.strip()]
            nbox = len(rows)
            for row in rows:
                if len(row) != 5 or row[0] != '0':
                    st['label_bad_rows'] += 1
        else:
            st['label_file_absent'] += 1
            if r['boxes']:
                issues['label_missing_for_positive'].append(lab)
        st['boxes_actual'] += nbox
        st['boxes_manifest'] += r['boxes']
        if nbox != r['boxes']:
            st['box_count_mismatch'] += 1; issues['box_count_mismatch'].append(lab)
        st['positive_actual'] += int(nbox > 0)
        st['negative_actual'] += int(nbox == 0)
    res['splits'][s] = dict(st)

res['issues'] = {k: {'count': len(v), 'examples': v[:10]} for k, v in issues.items()}
res['sources_by_split'] = {s: dict(Counter(r['source'] for r in rs)) for s, rs in by_split.items()}
json.dump(res, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(json.dumps(res, ensure_ascii=False, indent=1))

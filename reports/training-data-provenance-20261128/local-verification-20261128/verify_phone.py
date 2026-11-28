"""Read-only check of phone-verifier-20261016b: manifest rows vs crop files on disk.
Usage: python -I verify_phone.py <dataset_dir> <out_json>
"""
import hashlib, json, os, sys
from collections import Counter

ds, out = sys.argv[1], sys.argv[2]
mp = os.path.join(ds, 'manifest.json')
m = json.load(open(mp, encoding='utf-8'))
rows = m['rows']
row_keys = Counter(k for r in rows for k in r)
man = Counter(f"{r['split']}/{r['class']}" for r in rows)
disk = Counter()
disk_files = set()
for split in ('train', 'val'):
    root = os.path.join(ds, split)
    for cls in sorted(os.listdir(root)):
        d = os.path.join(root, cls)
        if not os.path.isdir(d):
            continue
        for f in os.listdir(d):
            disk[f'{split}/{cls}'] += 1
            disk_files.add(f'{split}/{cls}/{f}')
row_files = set(r['file'] for r in rows)
crop_sha_key = next((k for k in row_keys if 'crop' in k and 'sha' in k), None)
sha_ok = sha_bad = 0
if crop_sha_key:
    for r in rows:
        p = os.path.join(ds, r['file'])
        if os.path.isfile(p):
            h = hashlib.sha256(open(p, 'rb').read()).hexdigest()
            if h == r[crop_sha_key]:
                sha_ok += 1
            else:
                sha_bad += 1
res = {
    'manifest_sha256': hashlib.sha256(open(mp, 'rb').read()).hexdigest(),
    'rows': len(rows), 'row_keys': dict(row_keys),
    'declared_counts': m['counts'], 'manifest_row_counts': dict(man), 'disk_counts': dict(disk),
    'rows_missing_on_disk': len(row_files - disk_files),
    'disk_files_not_in_manifest': len(disk_files - row_files),
    'crop_sha_key': crop_sha_key, 'crop_sha_ok': sha_ok, 'crop_sha_bad': sha_bad,
    'origin_counts': dict(Counter(r.get('origin') for r in rows)),
    'distinct_source_images': len(set(r.get('image_sha256') for r in rows)),
    'coco_phone_addition': m.get('coco_phone_addition'),
}
json.dump(res, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(json.dumps(res, ensure_ascii=False, indent=1))

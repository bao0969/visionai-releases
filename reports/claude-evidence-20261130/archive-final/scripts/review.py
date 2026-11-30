"""Independent review of the catalogue (and, if given, the ZIP). Does not import pipeline code.
Usage: python -I -X utf8 review.py <csv> [<zip>]"""
import collections, csv, hashlib, json, random, re, sys, zipfile

csvp = sys.argv[1]
zipp = sys.argv[2] if len(sys.argv) > 2 else None
res = {}
raw = open(csvp, 'rb').read(3)
res['csv_utf8_bom'] = raw == b'\xef\xbb\xbf'
rows = list(csv.DictReader(open(csvp, encoding='utf-8-sig', newline='')))
res['csv_rows'] = len(rows)
packed = [r for r in rows if r['Trạng thái'] == 'Có trong gói']
dups = [r for r in rows if r['Trạng thái'].startswith('Bản trùng')]
res['packed'] = len(packed)
zp = collections.Counter(r['Đường dẫn trong ZIP'] for r in packed)
res['packed_zip_paths_unique'] = all(v == 1 for v in zp.values())
sh = collections.Counter(r['SHA-256'] for r in packed)
res['packed_sha_unique'] = all(v == 1 for v in sh.values())
by_zip = {r['Đường dẫn trong ZIP']: r['SHA-256'] for r in packed}
res['dup_rows'] = len(dups)
res['dup_rows_point_to_packed_same_sha'] = sum(1 for r in dups if by_zip.get(r['Đường dẫn trong ZIP']) == r['SHA-256'])
res['packed_bad_kinds'] = sum(1 for r in packed if r['Nhóm'].startswith('Trọng số') or r['Đường dẫn gốc'].lower().endswith(('.npy', '.npz', '.pt', '.onnx', '.part', '.partial')))
res['packed_bytes'] = sum(int(r['Kích thước (byte)']) for r in packed)
random.seed(1128)
sample = random.sample(packed, min(400, len(packed)))
ok = 0; bad = []
for r in sample:
    h = hashlib.sha256()
    with open(r['Đường dẫn gốc'], 'rb') as f:
        for b in iter(lambda: f.read(1 << 22), b''):
            h.update(b)
    if h.hexdigest() == r['SHA-256']:
        ok += 1
    else:
        bad.append(r['Đường dẫn gốc'])
res['sample_source_rehash'] = f'{ok}/{len(sample)}'
res['sample_source_rehash_bad'] = bad[:5]
by_sha = collections.defaultdict(list)
for r in rows:
    if r['SHA-256']:
        by_sha[r['SHA-256']].append(r)
# knife v4 cross-check against its own manifest
m = json.load(open(r'E:\du-an-work\data\datasets\yolo-knife-reviewed-quarantine-v4-20261015\split_manifest.json', encoding='utf-8'))
img_in = lab_in = split_ok = 0
for rec in m['records']:
    rs = by_sha.get(rec['sha256'], [])
    if any(x['Trạng thái'] in ('Có trong gói',) or x['Trạng thái'].startswith('Bản trùng') for x in rs):
        img_in += 1
    if any((x['Split'] == rec['split'] or re.search(re.escape(rec['split']) + r' ×\d+ \[[^\]]*yolo-knife-reviewed-quarantine-v4-20261015.split_manifest\.json', x['Split'])) for x in rs if x['Đường dẫn gốc'].replace('/', '\\').lower() == rec['image'].replace('/', '\\').lower()):
        split_ok += 1
    if rec.get('label_sha256') and rec['label_sha256'] in by_sha:
        lab_in += 1
res['knife_v4_images_in_catalog'] = f'{img_in}/{len(m["records"])}'
res['knife_v4_labels_in_catalog'] = f'{lab_in}/{sum(1 for r in m["records"] if r.get("label_sha256"))}'
res['knife_v4_split_matches_manifest'] = f'{split_ok}/{len(m["records"])}'
pv = [r for r in rows if r['Đường dẫn gốc'].lower().startswith('e:\\du-an-work\\data\\phone-verifier-20261016b\\') and r['Nhóm'] != 'Manifest/bằng chứng']
res['phone_verifier_crops_rows'] = len(pv)
res['phone_verifier_split'] = dict(collections.Counter(r['Split'] for r in pv))
fpi = [r for r in rows if '01_fpi_det\\fpi_training\\extracted\\' in r['Đường dẫn gốc'].lower() and r['Đường dẫn gốc'].lower().endswith(('.jpg', '.png'))]
res['fpi_extracted_images_rows'] = len(fpi)
res['status_counts'] = dict(collections.Counter(r['Trạng thái'] for r in rows))
if zipp:
    with zipfile.ZipFile(zipp) as z:
        names = set(z.namelist())
        want = set(by_zip) | {'DANH_MUC_TUNG_TEP.csv', 'BAO_CAO.html'}
        res['zip_entries'] = len(names)
        res['zip_missing_vs_csv'] = len(want - names)
        res['zip_extra_vs_csv'] = len(names - want)
        ok = 0
        for r in random.sample(packed, min(400, len(packed))):
            h = hashlib.sha256()
            with z.open(r['Đường dẫn trong ZIP']) as f:
                for b in iter(lambda: f.read(1 << 22), b''):
                    h.update(b)
            ok += h.hexdigest() == r['SHA-256']
        res['zip_sample_member_sha'] = f'{ok}/400'
        csv_in_zip = z.read('DANH_MUC_TUNG_TEP.csv')
        res['zip_csv_identical_to_local_csv'] = hashlib.sha256(csv_in_zip).hexdigest() == hashlib.sha256(open(csvp, 'rb').read()).hexdigest()
print(json.dumps(res, ensure_ascii=False, indent=1))

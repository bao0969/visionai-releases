import fs from 'node:fs';
import path from 'node:path';
import { parseDatasetVersion, serializeDatasetVersion, verifyDatasetVersion, type DatasetVersion } from './dataset-version.ts';

/** The directory is reserved exclusively; manifest.json is the commit marker,
 * written last. An interrupted build is never presented as a complete version. */
export function publishDatasetVersion(root: string, version: DatasetVersion, unusableJsonl?: string): string {
  if (parseDatasetVersion(version.manifest.datasetVersion) === null) throw new TypeError('Invalid dataset version');
  const check = verifyDatasetVersion(version);
  if (!check.ok) throw new TypeError(check.reason);
  fs.mkdirSync(root, { recursive: true });
  const target = path.join(root, version.manifest.datasetVersion);
  fs.mkdirSync(target); // EEXIST is a conflict, including an interrupted older build.
  const files = serializeDatasetVersion(version);
  const write = (name: string, value: string) => {
    const fd = fs.openSync(path.join(target, name), 'wx', 0o600);
    try { fs.writeFileSync(fd, value, 'utf8'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
  };
  write('records.jsonl', files.recordsJsonl);
  if (unusableJsonl) write('unusable.jsonl', unusableJsonl);
  write('manifest.json.tmp', files.manifestJson);
  fs.renameSync(path.join(target, 'manifest.json.tmp'), path.join(target, 'manifest.json'));
  return target;
}

// Offline public CSI data only. Node's bundled codec avoids a new native wheel.
import { createReadStream } from 'node:fs';
import { createZstdDecompress } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
if (process.argv.length !== 3) throw new Error('Expected one local .zst path');
await pipeline(createReadStream(process.argv[2]), createZstdDecompress(), process.stdout);

/** Local, opt-in browser experiment. No production manifest or model mutation. */
import { createServer } from 'vite';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { resolve, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const project = resolve(root, '../..');
const [profilePath, videoPath, outputPath] = process.argv.slice(2);
if (!profilePath || !videoPath || !outputPath) throw new Error('Usage: node scripts/knife-browser-diagnostic/server.mjs PROFILE.json VIDEO.mp4 OUTPUT_DIR');
const profileFile = resolve(profilePath);
const profile = JSON.parse(readFileSync(profileFile, 'utf8'));
const backend = profile.backend ?? 'private-webgpu';
if (!['wasm', 'private-webgpu'].includes(backend)) throw new Error('Unsupported diagnostic backend');
if (backend === 'wasm' && profile.auxiliary !== undefined) throw new Error('The default WASM worker runs a single model');
if (typeof profile.threshold !== 'number' || !Number.isFinite(profile.threshold)
  || profile.threshold <= 0 || profile.threshold >= 1) throw new Error('A finite locked threshold between0 and1 is required');
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const fsUrl = path => `/@fs/${path.replaceAll('\\', '/')}`;
const modelPaths = [];
function spec(value) {
  const path = isAbsolute(value.modelPath) ? value.modelPath : resolve(dirname(profileFile), value.modelPath);
  if (!/^[a-f0-9]{64}$/.test(value.sha256) || hash(path) !== value.sha256) throw new Error('Model hash differs from the declared profile');
  if (![512, 640].includes(value.inputSize)) throw new Error('Only measured 512/640px model contracts supported');
  modelPaths.push(dirname(path));
  return { url: `${fsUrl(path)}?sha256=${value.sha256}`, sha256: value.sha256, inputSize: value.inputSize, threshold: profile.threshold, classes: ['Dao'], externalData: [], published: false };
}
const primary = spec(profile.primary);
const auxiliary = profile.auxiliary === undefined ? undefined : spec(profile.auxiliary);
const coco = spec(profile.coco);
const video = resolve(videoPath);
const output = resolve(outputPath);
mkdirSync(output, { recursive: true });
let owner = null;
const runtimeSources = Object.fromEntries(['app/knife-client.ts','app/knife-webgpu-worker.ts','app/knife-worker.ts',
  'app/knife-worker-policy.ts','app/knife-protocol.ts','app/knife-regions.ts',
  'app/vision-base.ts','lib/replay/replay.ts','scripts/knife-browser-diagnostic/main.ts',
  'scripts/knife-browser-diagnostic/server.mjs','scripts/knife-browser-diagnostic/index.html'].map(p => [p, hash(resolve(project,p))]));
const fixture = { mode: backend === 'wasm' ? 'knife-worker' : 'gpu-ensemble', liveCoco: true, runId:randomUUID(),
  profiles: [{ name: backend === 'wasm' ? 'single-model-wasm' : auxiliary ? 'm512-s640-gpu-ensemble' : 'single-model-private-webgpu', spec: primary }], auxiliaryModels: auxiliary ? [auxiliary] : [],
  cocoModel: coco, coco: [{ frame_width:960, frame_height:540, people:[], phones:[] }],
  videoUrl: fsUrl(video), videoSha256: hash(video), runtimeSources,
  ensembleProfile: { primary, auxiliary, threshold:profile.threshold, frameMaxWidth:960,
    cropMode:backend === 'wasm' ? 'production-person-regions' : 'full-frame',
    backend, adapterVendor:'amd', maxResultAgeMs:1500 },
};
fixture.ensembleProfileSha256 = createHash('sha256').update(JSON.stringify(fixture.ensembleProfile)).digest('hex');
const server = await createServer({ configFile:false, root, publicDir:false, cacheDir:resolve(output,'vite-cache'),
  // These are already bundled ORT distributions. Late optimizer discovery in
  // the WASM worker otherwise reloads the page after it has claimed the lease.
  optimizeDeps:{exclude:['onnxruntime-web','onnxruntime-web/wasm','onnxruntime-web/webgpu']},
  resolve:{alias:{'onnxruntime-web/wasm':resolve(project,'node_modules/onnxruntime-web/dist/ort.wasm.bundle.min.mjs'),
    'onnxruntime-web/webgpu':resolve(project,'node_modules/onnxruntime-web/dist/ort.webgpu.bundle.min.mjs')}},
  server:{host:'127.0.0.1',port:5187,strictPort:true,watch:null,fs:{allow:[project,dirname(video),...modelPaths]},
    headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}},
  plugins:[{name:'local-knife-receipt',configureServer(server){server.middlewares.use(async(req,res,next)=>{
    if(req.url==='/diagnostic-fixture'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(fixture));return;}
    if(!['/diagnostic-claim','/diagnostic-release','/diagnostic-result','/diagnostic-error'].includes(req.url)||req.method!=='POST'){next();return;}
    const chunks=[];let size=0;
    for await(const chunk of req){size+=chunk.length;if(size>10_000_000){res.statusCode=413;res.end();return;}chunks.push(chunk);}
    try{
      const body=JSON.parse(Buffer.concat(chunks).toString());
      if(req.url==='/diagnostic-claim'){
        if(owner||typeof body.owner!=='string'){res.statusCode=409;res.end();return;}owner=body.owner;res.end('{}');return;
      }
      if(req.url==='/diagnostic-release'){
        if(body.owner!==owner){res.statusCode=403;res.end();return;}owner=null;res.end('{}');return;
      }
      const filename=`${Date.now()}-${req.url==='/diagnostic-error'?'error':'result'}.json`;
      if(req.url==='/diagnostic-result'){
        const changed=Object.entries(runtimeSources).filter(([p,expected])=>hash(resolve(project,p))!==expected).map(([p])=>p);
        if(changed.length){
          writeFileSync(resolve(output,`${Date.now()}-invalidated.json`),JSON.stringify({...body,evidence_valid:false,changedSources:changed},null,2));
          throw new Error('Runtime source changed; repeat only after restarting the diagnostic server');
        }
      }
      writeFileSync(resolve(output,filename),JSON.stringify(body,null,2));
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({saved:filename}));
      console.log(JSON.stringify({saved:filename,workers:body.workers,events:body.events,error:body.error}));
    }catch(error){res.statusCode=400;res.end(String(error));}
  });}}]});
await server.listen();
const url=`http://127.0.0.1:5187/?runId=${fixture.runId}`;
writeFileSync(resolve(output,'RUN.json'),JSON.stringify({url,profileSha256:fixture.ensembleProfileSha256},null,2));
console.log(`Local experimental knife benchmark: ${url}`);

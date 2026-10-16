import { KnifeWorkerClient } from '../../app/knife-client.ts';
import { planKnifeRegions } from '../../app/knife-regions.ts';
import { analyzeFrameSample } from '../../app/behavior.ts';
import { replayClip, type ReplayFrame } from '../../lib/replay/replay.ts';
import * as ort from 'onnxruntime-web/webgpu';
import { COCO_CLASSES, COCO_PERSON_THRESHOLD, COCO_PHONE_THRESHOLD, runSession, decodeDetections, deduplicatePeople, inferCoarsePosture, fetchModelBytes, type Detection, type ManifestEntry, type OrtSession } from '../../app/vision-base.ts';

type BBox = [number,number,number,number];
type VerifiedSpec = ManifestEntry & {sha256:string};
type CocoFrame = {frame_width:number;frame_height:number;
  people:Array<{bbox:BBox;score:number;posture:'standing'|'sitting'|'unknown'}>;
  phones:Array<{bbox:BBox;score:number}>};
type Fixture = {mode:string;liveCoco:boolean;runId:string;profiles:Array<{name:string;spec:VerifiedSpec}>;
  auxiliaryModels:VerifiedSpec[];cocoModel:VerifiedSpec;coco:CocoFrame[];videoUrl:string;
  runtimeSources:Record<string,string>;ensembleProfile:unknown;ensembleProfileSha256:string;
  videoSha256:string;cocoInputSha256?:string};

const video = document.querySelector('video')!;
const banner = document.querySelector('#alert')! as HTMLElement;
const log = document.querySelector('#log')!;
const progress = (value: unknown) => { log.textContent = JSON.stringify(value, null, 2); };
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let leaseOwner: string | null = null;

async function main() {
  const fixture = await fetch('/diagnostic-fixture').then((r) => r.json()) as Fixture;
  if(new URLSearchParams(location.search).get('runId')!==fixture.runId){banner.textContent='Mở liên kết phiên thử mới được in trong terminal.';return;}
  if (!['knife-worker','gpu-ensemble'].includes(fixture.mode)) { banner.textContent = 'Đang dùng bài kiểm tra chi phí riêng'; return; }
  const requested = new URLSearchParams(location.search).get('model');
  const profiles = fixture.profiles.filter((p: { name: string }) => !requested || requested === p.name);
  if (!profiles.length) { banner.textContent = 'Phép thử này chưa được lên lịch'; return; }
  const owner = crypto.randomUUID();
  const claim = await fetch('/diagnostic-claim',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({owner})});
  if (!claim.ok) { banner.textContent = 'Một phép thử khác đang chạy'; return; }
  leaseOwner = owner;
  let cocoSession: OrtSession | null = null;
  const cocoSpec = {...fixture.cocoModel,classes:[...COCO_CLASSES],externalData:[],threshold:COCO_PERSON_THRESHOLD};
  if(fixture.liveCoco){
    type Adapter = NonNullable<typeof ort.env.webgpu.adapter> & {info:{vendor:string}};
    const gpu=(navigator as Navigator & {gpu?:{requestAdapter(options:{powerPreference:string}):Promise<Adapter|null>}}).gpu;
    const adapter=await gpu?.requestAdapter({powerPreference:'low-power'});
    if(!adapter||adapter.info.vendor.toLowerCase()!=='amd')throw new Error('AMD-only primary coexistence test');
    ort.env.wasm.numThreads=1;ort.env.wasm.proxy=false;ort.env.logLevel='warning';ort.env.webgpu.adapter=adapter;
    const verified=await fetchModelBytes(cocoSpec.url,cocoSpec.sha256);
    cocoSession=await ort.InferenceSession.create(verified.bytes,{executionProviders:['webgpu'],graphOptimizationLevel:'all'});
  }
  for (const profile of profiles) {
    const frames: ReplayFrame[] = [];
    const cocoLatencies: number[]=[];
    const rawScans: Array<{latencyMs:number; captureTime:number; returnedAt:number; regions:number;modelRuns:number}> = [];
    const NativeWorker = globalThis.Worker;
    // Observe actual protocol replies, including those the unmodified client
    // rejects as stale. Accepted-only latency would hide a model that is too slow.
    globalThis.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (options?.name === 'visionai-knife') this.addEventListener('message', (event) => {
          if (event.data.type === 'result') rawScans.push({latencyMs:event.data.latencyMs,
            captureTime:event.data.captureTime,returnedAt:video.currentTime*1000,
            regions:event.data.regionCount ?? event.data.outputs.length,modelRuns:event.data.outputs.length});
        });
      }
    };
    const replayOptions = {knifeThreshold:profile.spec.threshold,
      modelVersion:fixture.ensembleProfileSha256 ?? profile.spec.sha256,configVersion:'experimental-live-coco-2hz-1000ms-expiry'};
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d')!;
    const qualityCanvas = document.createElement('canvas');
    qualityCanvas.width = 64; qualityCanvas.height = 36;
    const qualityContext = qualityCanvas.getContext('2d', { willReadFrequently: true })!;
    let previousGray: Uint8Array | null = null;
    let lastCoco: CocoFrame | null = null;
    let lastCocoAt = -Infinity;
    let lastCocoStart = -Infinity;
    let cocoBusy = false;
    const client = new KnifeWorkerClient(profile.spec, () => 1, () => video.currentTime*1000,
      fixture.mode==='gpu-ensemble'?{adapterVendor:'amd',auxiliary:fixture.auxiliaryModels[0]}:undefined);
    let callback = 0;
    try {
      video.src = fixture.videoUrl;
      video.load();
      if (video.readyState < 2) await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Video load failed'));
      });
      canvas.width = Math.min(960,video.videoWidth);
      canvas.height = Math.round(video.videoHeight*canvas.width/video.videoWidth);
      client.start();
      const deadline = performance.now()+60_000;
      while (client.statusNow() !== 'ready') {
        if (client.statusNow() === 'failed' || performance.now() > deadline) throw new Error(JSON.stringify(client.diagnostics()));
        progress({ model: profile.name, worker: client.diagnostics() });
        await delay(150);
      }
      let lastTime = -Infinity;
      let error: unknown;
      const tick = async (_now: number, metadata: VideoFrameCallbackMetadata) => {
        try {
          const ms = metadata.mediaTime*1000;
          if (ms-lastTime >= 90) {
            lastTime = ms;
            // Previously measured COCO detections at/before this exact video time,
            // never ground-truth person boxes or a model-generated event label.
            let detected = fixture.coco[Math.min(fixture.coco.length-1, Math.floor(ms/200))];
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
            if(cocoSession && !cocoBusy && ms-lastCocoStart>=500){
              cocoBusy=true;lastCocoStart=ms;
              void (async()=>{
              const start=performance.now();
              const raw=await runSession(ort,cocoSession!,cocoSpec,canvas,canvas.width,canvas.height);
              if(!raw||raw.data.some(v=>!Number.isFinite(v)))throw new Error('Invalid live COCO output');
              cocoLatencies.push(performance.now()-start);
              const people=inferCoarsePosture(deduplicatePeople(decodeDetections(raw,cocoSpec,'posture',new Set([0]))),2.3,{width:canvas.width,height:canvas.height});
              const phones=decodeDetections(raw,{...cocoSpec,threshold:COCO_PHONE_THRESHOLD},'phone',new Set([67]));
              lastCocoAt=ms;
              lastCoco={frame_width:canvas.width,frame_height:canvas.height,
                people:people.map(p=>({bbox:[p.x1,p.y1,p.x2,p.y2] as BBox,score:p.score,posture:p.posture??'unknown'})),
                phones:phones.map(p=>({bbox:[p.x1,p.y1,p.x2,p.y2] as BBox,score:p.score}))};
              })().catch(reason=>{error=reason;video.pause();}).finally(()=>{cocoBusy=false;});
            }
            if(cocoSession)detected=lastCoco&&ms-lastCocoAt<=1000?lastCoco:{frame_width:canvas.width,frame_height:canvas.height,people:[],phones:[]};
            const people: Detection[] = detected.people.map((p) => ({
              x1:p.bbox[0], y1:p.bbox[1], x2:p.bbox[2], y2:p.bbox[3], score:p.score,
              posture:p.posture, classId:0, label:'person', group:'posture',
            }));
            if (client.readyForFrame()) client.offer(canvas, {
              generation:1, frameId:metadata.presentedFrames, mediaTime:metadata.mediaTime, captureTime:ms,
              sourceWidth:canvas.width, sourceHeight:canvas.height,
              frameWidth:detected.frame_width, frameHeight:detected.frame_height,
            }, fixture.mode==='gpu-ensemble' ? [{x:0,y:0,width:canvas.width,height:canvas.height}] : planKnifeRegions({ people, frameWidth:detected.frame_width, frameHeight:detected.frame_height,
              sourceWidth:canvas.width, sourceHeight:canvas.height, inputSize:profile.spec.inputSize,
              maxRegions:client.regionBudget(), rotation:client.scanCount() }));
            const scan = client.freshResult(video.currentTime*1000, 1);
            qualityContext.drawImage(canvas, 0, 0, 64, 36);
            const quality = analyzeFrameSample(qualityContext.getImageData(0,0,64,36).data,64,36,previousGray);
            previousGray = quality.grayscale;
            frames.push({ sampleId:`demo-${metadata.presentedFrames}`,videoId:'public-demo-13s',
              cameraId:'publisher-demo',timestampMs:ms,frameWidth:detected.frame_width,frameHeight:detected.frame_height,
              people:detected.people,phones:detected.phones,
              knives:scan?.detections.map((d) => ({bbox:[d.x1,d.y1,d.x2,d.y2],score:d.score})) ?? [],
              cameraGeneration:1,knifeScan:scan ? {frameId:scan.frameId,captureTimeMs:scan.captureTimeMs,generation:scan.generation}:null,
              quality:{compromised:quality.compromised,reason:quality.reason},
              ...(fixture.liveCoco?{cocoCaptureTimeMs:lastCocoAt}:{} ) });
            const replay = replayClip(frames,replayOptions);
            const held = replay.events.filter((e) => e.behavior === 'knife_holder');
            banner.textContent = held.length ? `CẢNH BÁO: Có người cầm dao · ${profile.name}` : `Đang quét · ${profile.name}`;
            banner.style.background = held.length ? '#b91c1c' : '#374151';
            progress({model:profile.name,seconds:ms/1000,frames:frames.length,events:held,worker:client.diagnostics()});
          }
        } catch (reason) { error = reason; video.pause(); }
        if (!video.ended && !error) callback = video.requestVideoFrameCallback(tick);
      };
      callback = video.requestVideoFrameCallback(tick);
      await video.play();
      while (!video.ended && !error) await delay(100);
      video.cancelVideoFrameCallback(callback);
      while(cocoBusy)await delay(25);
      if (error) throw error;
      const replay = replayClip(frames,replayOptions);
      const result = {scope:fixture.liveCoco
        ? fixture.mode==='gpu-ensemble'?'browser_knife_private_webgpu_with_live_coco':'browser_knife_wasm_with_live_coco'
        :'browser_knife_worker_with_recorded_coco',profile,
        liveCoco:fixture.liveCoco,cocoModel:fixture.cocoModel,cocoLatencies,
        runtimeSources:fixture.runtimeSources,exclusiveBrowserLease:leaseOwner,
        ensembleProfile:fixture.ensembleProfile,ensembleProfileSha256:fixture.ensembleProfileSha256,
        visibility:document.visibilityState,hasFocus:document.hasFocus(),
        userAgent:navigator.userAgent,crossOriginIsolated,hardwareConcurrency:navigator.hardwareConcurrency,
        videoSha256:fixture.videoSha256,cocoInputSha256:fixture.cocoInputSha256,
        workers:client.diagnostics(),rawScans,events:replay.events,frames,
        displayedBanner:banner.textContent,
        knifeScanTimingMeasured:replay.knifeScanTimingMeasured,production_changed:false,promotable:false,
        caveats:['Single staged demonstration, not independent TEST accuracy',
          fixture.liveCoco?'COCO runs concurrently at most 2Hz; its detections expire after 1000ms; pose model and external notification not tested':'COCO person/phone inputs were recorded with native ORT; no concurrent browser COCO or pose runtime',
          'Actual production knife client/worker, ROI planner, decoder, freshness, confirmation and decision helpers used',
          'No external alert delivery tested; no production model activated']};
      const response = await fetch('/diagnostic-result',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(result)});
      if (!response.ok) throw new Error('Result receipt was not persisted');
      progress({model:profile.name,saved:await response.json(),events:replay.events,worker:client.diagnostics()});
    } finally { video.pause(); video.cancelVideoFrameCallback(callback); client.stop(); globalThis.Worker = NativeWorker; }
  }
  if(cocoSession)await cocoSession.release();
  document.body.dataset.complete = 'true';
}
main().catch(async (reason) => {
  const error = reason instanceof Error ? `${reason.message}\n${reason.stack}` : String(reason);
  banner.textContent = 'Lỗi phép thử'; progress({error});
  await fetch('/diagnostic-error',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({error})});
}).finally(async () => {
  if (leaseOwner) await fetch('/diagnostic-release',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({owner:leaseOwner})});
});

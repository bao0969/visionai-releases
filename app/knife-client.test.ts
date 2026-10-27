import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { KnifeWorkerClient } from './knife-client.ts';
import type { KnifeWorkerRequest, KnifeWorkerResponse } from './knife-protocol.ts';

class FakeWorker extends EventTarget {
  static latest: FakeWorker;
  sent: KnifeWorkerRequest[] = [];
  readonly url: string;
  constructor(url: string | URL) { super(); this.url=String(url); FakeWorker.latest = this; }
  postMessage(message: KnifeWorkerRequest) { this.sent.push(message); }
  terminate() {}
  reply(message: KnifeWorkerResponse) { this.dispatchEvent(new MessageEvent('message', { data: message })); }
}

const spec = {url:'/local-fixture.onnx',sha256:'fixture-only',inputSize:512,threshold:.2,
  externalData:[],classes:['Dao'],published:false};

test('a second worker failure waits for cooldown and uses the full restart budget', (t) => {
  installWorker(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 1000;
  const client = new KnifeWorkerClient(spec, () => 1, () => now);
  t.after(() => client.stop());
  client.start();
  FakeWorker.latest.reply({ type: 'error', phase: 'init', message: 'first fixture failure' });
  assert.equal(client.diagnostics().restarts, 1);
  now = 2000;
  FakeWorker.latest.reply({ type: 'error', phase: 'init', message: 'second fixture failure' });
  assert.equal(client.statusNow(), 'loading');
  t.mock.timers.tick(29_999);
  assert.equal(client.diagnostics().restarts, 1);
  now = 32_000;
  t.mock.timers.tick(1);
  assert.equal(client.diagnostics().restarts, 2);
  FakeWorker.latest.reply({ type: 'error', phase: 'init', message: 'third fixture failure' });
  assert.equal(client.statusNow(), 'failed');
});

test('a worker that never finishes initialization is recovered and Stop cancels watchdogs', (t) => {
  installWorker(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = new KnifeWorkerClient(spec, () => 1, () => 1000);
  client.start();
  t.mock.timers.tick(300_000);
  assert.equal(client.diagnostics().restarts, 1);
  assert.match(client.diagnostics().lastError ?? '', /quá thời gian/);
  client.stop();
  t.mock.timers.tick(200_000);
  assert.equal(client.statusNow(), 'unavailable');
  assert.equal(client.diagnostics().restarts, 1);
});

test('a bitmap completing after its worker timed out cannot enter the replacement worker', async (t) => {
  installWorker(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let resolveBitmap: (bitmap: ImageBitmap) => void = () => {};
  const previousBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true,
    value: () => new Promise<ImageBitmap>((resolve) => { resolveBitmap = resolve; }) });
  t.after(() => {
    if (previousBitmap) Object.defineProperty(globalThis, 'createImageBitmap', previousBitmap);
    else Reflect.deleteProperty(globalThis, 'createImageBitmap');
  });
  const client = new KnifeWorkerClient(spec, () => 1, () => 1000);
  t.after(() => client.stop());
  client.start();
  FakeWorker.latest.reply({ type: 'ready', backend: 'wasm', modelBytes: 1 });
  client.offer({} as CanvasImageSource, { generation: 1, frameId: 1, mediaTime: 1, captureTime: 1000,
    sourceWidth: 100, sourceHeight: 100, frameWidth: 100, frameHeight: 100 });
  t.mock.timers.tick(30_000);
  const replacement = FakeWorker.latest;
  assert.equal(client.diagnostics().restarts, 1);
  let closed = false;
  resolveBitmap({ close: () => { closed = true; } } as ImageBitmap);
  await Promise.resolve();
  assert.equal(closed, true);
  assert.equal(replacement.sent.some((message) => message.type === 'frame'), false);
});

test('default worker stays WASM; ensemble requires explicit configuration', (t) => {
  installWorker(t);
  const baseline=new KnifeWorkerClient(spec,()=>1,()=>800);
  baseline.start();assert.match(FakeWorker.latest.url,/knife-worker\.ts$/);
  assert.equal((FakeWorker.latest.sent[0] as Extract<KnifeWorkerRequest,{type:'init'}>).ensemble,undefined);
  baseline.stop();
  const ensemble={adapterVendor:'amd' as const,auxiliary:{url:'/s640.onnx',sha256:'a'.repeat(64),inputSize:640}};
  const candidate=new KnifeWorkerClient(spec,()=>1,()=>800,ensemble);
  candidate.start();t.after(()=>candidate.stop());
  assert.match(FakeWorker.latest.url,/knife-webgpu-worker\.ts$/);
  assert.deepEqual((FakeWorker.latest.sent[0] as Extract<KnifeWorkerRequest,{type:'init'}>).ensemble,ensemble);
  assert.equal(candidate.regionBudget(),1);
});

test('ensemble cannot decode a multi-class model through its one-class profile', (t) => {
  installWorker(t);
  const candidate=new KnifeWorkerClient({...spec,classes:['knife','phone']},()=>1,()=>800,
    {adapterVendor:'amd',auxiliary:{url:'/s.onnx',sha256:'a'.repeat(64),inputSize:640}});
  candidate.start();t.after(()=>candidate.stop());
  assert.equal(candidate.diagnostics().status,'failed');
  assert.match(candidate.diagnostics().lastError!,/one-class/);
});

test('explicit single-model WebGPU keeps full-frame cost and freshness rules', (t) => {
  installWorker(t);
  let now=800;
  const candidate=new KnifeWorkerClient(spec,()=>1,()=>now,{adapterVendor:'amd'});
  candidate.start();t.after(()=>candidate.stop());
  assert.match(FakeWorker.latest.url,/knife-webgpu-worker\.ts$/);
  assert.deepEqual((FakeWorker.latest.sent[0] as Extract<KnifeWorkerRequest,{type:'init'}>).ensemble,{adapterVendor:'amd'});
  const result=reply();
  assert.equal(result.type,'result');
  if(result.type!=='result')throw new Error('Fixture type');
  FakeWorker.latest.reply({...result,outputs:result.outputs.slice(0,1),regionCount:1,latencyMs:250});
  assert.equal(candidate.diagnostics().inferences,1);
  assert.equal(candidate.diagnostics().p95RunMs,250);
  assert.equal(candidate.regionBudget(),1);
  now=1800;
  FakeWorker.latest.reply({...result,frameId:2,outputs:result.outputs.slice(0,1),regionCount:1,latencyMs:250});
  assert.equal(candidate.diagnostics().inferences,1);
  assert.equal(candidate.diagnostics().staleFrame,1);
});

function installWorker(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'Worker');
  Object.defineProperty(globalThis,'Worker',{value:FakeWorker,configurable:true,writable:true});
  t.after(()=>{
    if (previous) Object.defineProperty(globalThis,'Worker',previous);
    else Reflect.deleteProperty(globalThis,'Worker');
  });
}

function reply(overrides: Partial<Extract<KnifeWorkerResponse,{type:'result'}>> = {}): KnifeWorkerResponse {
  const output = {region:{x:0,y:0,width:512,height:512},data:new Float32Array([100,100,20,40,.8]),
    dims:[1,5,1],scale:1,padX:0,padY:0};
  return {type:'result',generation:1,frameId:1,mediaTime:0,captureTime:0,latencyMs:1800,
    sourceWidth:512,sourceHeight:512,frameWidth:512,frameHeight:512,outputs:[output,output],...overrides};
}

test('a late two-region scan reduces the next budget without accepting stale knife evidence', (t) => {
  installWorker(t);
  // Node has no browser Worker/ImageBitmap; install their test seams explicitly.
  let now = 1800;
  const client = new KnifeWorkerClient(spec,()=>1,()=>now);
  client.start();
  t.after(()=>client.stop());
  const worker = FakeWorker.latest;
  worker.reply({type:'ready',backend:'wasm',modelBytes:1});
  assert.equal(client.regionBudget(),2);
  worker.reply(reply());
  assert.equal(client.regionBudget(),1);
  assert.equal(client.freshResult(now,1),null);
  assert.equal(client.diagnostics().inferences,0);
  assert.equal(client.diagnostics().staleFrame,1);
  assert.equal(client.diagnostics().p50LatencyMs,null);
  assert.equal(client.diagnostics().p50RunMs,900);

  now = 2600;
  const single = (reply() as Extract<KnifeWorkerResponse,{type:'result'}>).outputs.slice(0,1);
  worker.reply(reply({frameId:2,captureTime:1800,latencyMs:800,outputs:single}));
  assert.equal(client.diagnostics().inferences,1);
  assert.equal(client.freshResult(now,1)?.frameId,2);
  assert.equal(client.freshResult(now,1)?.detections.length,1);
});

test('old-camera scan timing cannot change the active camera region budget', (t) => {
  installWorker(t);
  const client = new KnifeWorkerClient(spec,()=>2,()=>1800);
  client.start(); t.after(()=>client.stop());
  FakeWorker.latest.reply(reply({generation:1,latencyMs:5000}));
  assert.equal(client.regionBudget(),2);
  assert.equal(client.diagnostics().p50RunMs,null);
  assert.equal(client.diagnostics().staleGeneration,1);
  assert.equal(client.freshResult(1800,2),null);
});

test('unusable timing cannot corrupt the cost estimate on rejected scans', (t) => {
  installWorker(t);
  const client = new KnifeWorkerClient(spec,()=>1,()=>1800);
  client.start(); t.after(()=>client.stop());
  for (const latencyMs of [NaN,Infinity,0,-1]) FakeWorker.latest.reply(reply({latencyMs}));
  assert.equal(client.regionBudget(),2);
  assert.equal(client.diagnostics().p50RunMs,null);
  assert.equal(client.diagnostics().inferences,0);
});

test('multiple model outputs from one region retain the combined scan cost', (t) => {
  installWorker(t);
  const client = new KnifeWorkerClient(spec,()=>1,()=>800);
  client.start();t.after(()=>client.stop());
  FakeWorker.latest.reply({type:'ready',backend:'webgpu',modelBytes:1});
  FakeWorker.latest.reply(reply({regionCount:1,latencyMs:800}));
  assert.equal(client.diagnostics().backend,'webgpu');
  assert.equal(client.diagnostics().p50RunMs,800);
  assert.equal(client.diagnostics().lastRegions,1);
  assert.equal(client.regionBudget(),1);
  assert.equal(client.freshResult(800,1)?.regions,1);
});

test('invalid region counts fall back to the single-model output count', (t) => {
  installWorker(t);
  const client = new KnifeWorkerClient(spec,()=>1,()=>1800);
  client.start();t.after(()=>client.stop());
  for(const regionCount of [0,-1,3,NaN])FakeWorker.latest.reply(reply({regionCount}));
  assert.equal(client.diagnostics().p50RunMs,900);
  assert.equal(client.diagnostics().inferences,0);
});

test('ROI count budgets for slow scans instead of repeating a median-only overshoot', (t) => {
  installWorker(t);
  const client=new KnifeWorkerClient(spec,()=>1,()=>1000);
  client.start();t.after(()=>client.stop());
  FakeWorker.latest.reply({type:'ready',backend:'wasm',modelBytes:1});
  for(const [index,latencyMs] of [840,880,890,910,960].entries()){
    FakeWorker.latest.reply(reply({frameId:index+1,captureTime:100,latencyMs}));
  }
  assert.equal(client.diagnostics().p50RunMs,445);
  assert.equal(client.diagnostics().p95RunMs,480);
  assert.equal(client.regionBudget(),1);
  assert.equal(client.freshResult(1000,1)?.detections.length,1);
  assert.equal(client.freshResult(1601,1),null);
});

test('iPhone host: no worker is spawned, scans are spaced and limited to one crop', (t) => {
  installWorker(t);
  FakeWorker.latest = undefined as unknown as FakeWorker;
  const host = new FakeWorker('in-page');
  FakeWorker.latest = undefined as unknown as FakeWorker;
  let now = 800;
  const client = new KnifeWorkerClient(spec, () => 1, () => now, undefined, {
    transport: () => host, minIntervalMs: 1_500, maxRegions: 1,
  });
  client.start(); t.after(() => client.stop());
  assert.equal(FakeWorker.latest, undefined, 'no dedicated worker on this host');
  assert.equal(host.sent[0].type, 'init');
  host.reply({ type: 'ready', backend: 'wasm', modelBytes: 1 });
  assert.equal(client.statusNow(), 'ready');
  assert.equal(client.readyForFrame(), true);
  assert.equal(client.regionBudget(), 1, 'one crop even before any latency is known');
  // A fast scan would allow more crops; the host still caps it at one.
  const scan = reply() as Extract<KnifeWorkerResponse, { type: 'result' }>;
  host.reply({ ...scan, captureTime: 800, regionCount: 1, outputs: scan.outputs.slice(0, 1), latencyMs: 100 });
  assert.equal(client.regionBudget(), 1);
  // Spacing: the worker's 700 ms would allow another scan here; this host waits 1.5 s.
  (client as unknown as { lastSentAtMs: number }).lastSentAtMs = 800;
  now = 1_600;
  assert.equal(client.readyForFrame(), false);
  now = 2_300;
  assert.equal(client.readyForFrame(), true);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { replayClip, replayManifest, type ReplayFrame, type ReplayPerson } from './replay.ts';
import { scoreReplay, type GroundTruthEvent } from './metrics.ts';

const person = (x1: number, posture: ReplayPerson['posture'], extra: Partial<ReplayPerson> = {}): ReplayPerson => ({
  bbox: [x1, 100, x1 + 200, 500],
  score: 0.85,
  posture,
  ...extra,
});

/** A phone inside the upper half of a person box at `x1`, i.e. held. */
const heldPhone = (x1: number) => ({ bbox: [x1 + 80, 180, x1 + 120, 260] as const, score: 0.6 });

function clip(options: {
  frames: number;
  stepMs: number;
  people: (index: number) => readonly ReplayPerson[];
  phones?: (index: number) => readonly { bbox: readonly [number, number, number, number]; score: number }[];
  knives?: (index: number) => readonly { bbox: readonly [number, number, number, number]; score: number }[];
  videoId?: string;
}): ReplayFrame[] {
  return Array.from({ length: options.frames }, (_item, index) => ({
    sampleId: `f${index}`,
    videoId: options.videoId ?? 'v1',
    cameraId: 'cam-1',
    timestampMs: index * options.stepMs,
    frameWidth: 960,
    frameHeight: 540,
    people: options.people(index),
    phones: options.phones?.(index) ?? [],
    knives: options.knives?.(index) ?? [],
    conditions: { distance: 'medium', occlusion: 'none', lighting: 'indoor' },
  }));
}

test('replay chạy qua cả chuỗi khung hình và xác nhận hành vi theo thời gian', () => {
  const result = replayClip(clip({
    frames: 20,
    stepMs: 200,
    people: () => [person(100, 'sitting')],
    phones: () => [heldPhone(100)],
  }));
  const phoneEvents = result.events.filter((event) => event.behavior === 'sitting_phone');
  assert.equal(phoneEvents.length, 1, 'một lần xác nhận, các khung sau là cùng một incident');
  assert.equal(phoneEvents[0].trackId, 1);
  // 1500ms of continuous hold at 200ms per frame: confirmed on the frame at or
  // just past the threshold, not on the first frame.
  assert.ok(phoneEvents[0].captureTime >= 1_500, `xác nhận quá sớm: ${phoneEvents[0].captureTime}`);
  assert.ok(phoneEvents[0].captureTime <= 1_800);
  assert.equal(result.tracking.framesScored, 20);
});

test('ảnh rời rạc không tạo hành vi: một khung hình không phải chuỗi', () => {
  const result = replayClip(clip({
    frames: 1,
    stepMs: 200,
    people: () => [person(100, 'sitting')],
    phones: () => [heldPhone(100)],
  }));
  assert.deepEqual(result.events, []);
});

test('khoảng trống lấy mẫu lớn làm đứt chuỗi thay vì cộng dồn', () => {
  // Two frames 30 seconds apart: both are genuinely new pixels, so neither is
  // "frozen". What must not happen is the 30s gap counting as 30s of observed
  // holding — nothing was seen in between.
  const frames = clip({ frames: 2, stepMs: 30_000, people: () => [person(100, 'sitting')], phones: () => [heldPhone(100)] });
  const result = replayClip(frames);
  assert.equal(result.tracking.framesScored, 2, 'cả hai khung đều là khung hình mới');
  assert.deepEqual(result.events.filter((event) => event.behavior === 'sitting_phone'), []);
  assert.equal(result.tracking.tracksCreated, 2, 'quá TTL thì là người mới, không phải cùng một track');
});

test('mỗi video là một dòng thời gian riêng, không dùng chung tracker', () => {
  const frames = [
    ...clip({ frames: 10, stepMs: 200, people: () => [person(100, 'sitting')], phones: () => [heldPhone(100)], videoId: 'v1' }),
    ...clip({ frames: 10, stepMs: 200, people: () => [person(100, 'sitting')], phones: () => [heldPhone(100)], videoId: 'v2' }),
  ];
  const { clips } = replayManifest(frames);
  assert.deepEqual([...clips.keys()], ['v1', 'v2']);
  for (const result of clips.values()) {
    assert.equal(result.tracking.tracksCreated, 1, 'không được mang danh tính qua hai bản ghi khác nhau');
  }
});

test('hai người ngồi cầm điện thoại tạo hai sự kiện trong replay', () => {
  const result = replayClip(clip({
    frames: 20,
    stepMs: 200,
    people: () => [person(100, 'sitting'), person(500, 'sitting')],
    phones: () => [heldPhone(100), heldPhone(500)],
  }));
  const phoneEvents = result.events.filter((event) => event.behavior === 'sitting_phone');
  assert.equal(phoneEvents.length, 2);
  assert.deepEqual([...new Set(phoneEvents.map((event) => event.trackId))].sort(), [1, 2]);
});

test('điện thoại trên bàn cạnh người không tạo cảnh báo', () => {
  const result = replayClip(clip({
    frames: 20,
    stepMs: 200,
    people: () => [person(100, 'sitting')],
    // Below the reach region and outside the body box.
    phones: () => [{ bbox: [400, 520, 440, 540] as const, score: 0.7 }],
  }));
  assert.deepEqual(result.events.filter((event) => event.behavior === 'sitting_phone'), []);
});

test('đếm ID switch theo danh tính thật, và báo null khi không có ground truth', () => {
  const withTruth = replayClip(clip({
    frames: 10,
    stepMs: 200,
    people: (index) => [person(index % 2 === 0 ? 100 : 700, 'standing', { truthTrackId: 'person-a' })],
  }));
  // The person teleports between two positions, so IoU matching cannot hold one
  // identity: that is exactly what an ID switch is.
  assert.ok((withTruth.tracking.idSwitches ?? 0) > 0);

  const withoutTruth = replayClip(clip({ frames: 4, stepMs: 200, people: () => [person(100, 'standing')] }));
  assert.equal(withoutTruth.tracking.idSwitches, null, 'không có ground truth thì không được báo 0');
});

test('đếm posture flip và phân biệt flip không ổn định', () => {
  const result = replayClip(clip({
    frames: 12,
    stepMs: 200,
    // Truth is standing throughout; the detector flips halfway and stays flipped,
    // so the stabilized label changes once while the truth never does.
    people: (index) => [person(100, index < 6 ? 'standing' : 'sitting', { truthPosture: 'standing' })],
  }));
  assert.ok(result.tracking.postureFlips >= 1);
  assert.ok((result.tracking.unstablePostureFlips ?? 0) >= 1);
});

test('báo cáo gồm precision/recall/F1, false alarm theo giờ camera và độ trễ', () => {
  const frames = clip({
    frames: 60,
    stepMs: 200,
    people: () => [person(100, 'sitting')],
    phones: (index) => (index >= 10 ? [heldPhone(100)] : []),
  });
  const { clips } = replayManifest(frames);
  const groundTruth: GroundTruthEvent[] = [
    { videoId: 'v1', behavior: 'sitting_phone', startMs: 2_000, endMs: 12_000 },
  ];
  const report = scoreReplay({ clips, groundTruth, annotatedBehaviors: ['sitting_phone'] });

  assert.equal(report.behaviors.sitting_phone.counts.tp, 1);
  assert.equal(report.behaviors.sitting_phone.counts.fp, 0);
  assert.equal(report.behaviors.sitting_phone.counts.fn, 0);
  assert.equal(report.behaviors.sitting_phone.precision, 1);
  assert.equal(report.behaviors.sitting_phone.recall, 1);
  assert.equal(report.behaviors.sitting_phone.missedEventRate, 0);
  assert.equal(report.behaviors.sitting_phone.detectionDelayMs.samples, 1);
  assert.ok((report.behaviors.sitting_phone.detectionDelayMs.p50 ?? 0) >= 1_500);
  assert.equal(report.falseAlarmsPerCameraHour.overall, 0);
  assert.equal(report.coverage.clips, 1);
  assert.equal(report.coverage.byCondition.lighting.indoor, 60);
});

test('cảnh bình thường dài: báo số báo động sai trên mỗi giờ camera', () => {
  // An hour of ordinary footage at 1 frame per second, nobody holding anything.
  const frames = clip({
    frames: 3_600,
    stepMs: 1_000,
    people: () => [person(100, 'sitting')],
  });
  const { clips } = replayManifest(frames, { staleAfterMs: 1_500 });
  const report = scoreReplay({ clips, groundTruth: [], annotatedBehaviors: ['sitting_phone'] });
  assert.equal(report.behaviors.sitting_phone.counts.fp, 0);
  assert.equal(report.falseAlarmsPerCameraHour.sitting_phone, 0);
  assert.ok(report.coverage.cameraHours > 0.99 && report.coverage.cameraHours < 1.01);
});

test('hành vi bị bỏ sót được tính vào missed-event rate', () => {
  const frames = clip({ frames: 10, stepMs: 200, people: () => [person(100, 'sitting')] });
  const { clips } = replayManifest(frames);
  const report = scoreReplay({
    clips,
    groundTruth: [{ videoId: 'v1', behavior: 'sitting_phone', startMs: 0, endMs: 2_000 }],
    annotatedBehaviors: ['sitting_phone'],
  });
  assert.equal(report.behaviors.sitting_phone.counts.fn, 1);
  assert.equal(report.behaviors.sitting_phone.missedEventRate, 1);
  assert.equal(report.behaviors.sitting_phone.recall, 0);
});

test('a false knife alert in another video cannot match a missed knife at the same time', () => {
  const frames = [
    ...clip({ frames: 20, stepMs: 200, videoId: 'false-alert', people: () => [person(100, 'standing')],
      knives: () => [{ bbox: [180, 180, 220, 260], score: 0.8 }] }),
    ...clip({ frames: 20, stepMs: 200, videoId: 'missed-knife', people: () => [person(100, 'standing')] }),
  ];
  const { clips } = replayManifest(frames);
  assert.equal(clips.get('false-alert')?.events.filter((event) => event.behavior === 'knife_holder').length, 1);
  const report = scoreReplay({ clips, annotatedBehaviors: ['knife_holder'], groundTruth: [
    { videoId: 'missed-knife', behavior: 'knife_holder', startMs: 0, endMs: 3_800 },
  ] });
  assert.deepEqual(report.behaviors.knife_holder.counts, { tp: 0, fp: 1, fn: 1 });
  assert.equal(report.behaviors.knife_holder.recall, 0);
  assert.equal(report.behaviors.knife_holder.precision, 0);
});

test('subject-specific truth requires the alerted track to be that person', () => {
  const { clips } = replayManifest(clip({ frames: 20, stepMs: 200,
    people: () => [person(100, 'sitting', { truthTrackId: 'alice' }),
      person(500, 'sitting', { truthTrackId: 'bob' })],
    phones: () => [heldPhone(500)],
  }));
  for (const [subject, expected] of [
    ['alice', { tp: 0, fp: 1, fn: 1 }], ['bob', { tp: 1, fp: 0, fn: 0 }],
  ] as const) {
    const report = scoreReplay({ clips, annotatedBehaviors: ['sitting_phone'], groundTruth: [
      { videoId: 'v1', behavior: 'sitting_phone', startMs: 0, endMs: 3_800, subject },
    ] });
    assert.deepEqual(report.behaviors.sitting_phone.counts, expected);
  }
});

const heldKnife = { bbox: [180, 180, 220, 260] as const, score: 0.8 };

test('a repeated read after an alert cannot overwrite its subject identity', () => {
  const frames = clip({frames:20,stepMs:200,
    people:()=>[person(100,'standing',{truthTrackId:'holder'})],knives:()=>[heldKnife]});
  const first = replayClip(frames).events.find((event)=>event.behavior === 'knife_holder');
  assert.ok(first);
  const index = frames.findIndex((frame)=>frame.timestampMs === first.captureTime);
  frames.splice(index+1,0,{...frames[index],sampleId:'repeat-after-alert',people:[]});
  const {clips} = replayManifest(frames);
  const report = scoreReplay({clips,annotatedBehaviors:['knife_holder'],groundTruth:[
    {videoId:'v1',behavior:'knife_holder',startMs:0,endMs:3_800,subject:'holder'},
  ]});
  assert.deepEqual(report.behaviors.knife_holder.counts,{tp:1,fp:0,fn:0});
});

test('rereading one worker scan cannot manufacture two knife sightings', () => {
  const frames = clip({ frames: 20, stepMs: 200, people: () => [person(100, 'standing')],
    knives: () => [heldKnife] }).map((frame) => ({ ...frame,
    knifeScan: { frameId: 7, captureTimeMs: 0, generation: 0 },
  }));
  const replay = replayClip(frames);
  assert.deepEqual(replay.events.filter((event) => event.behavior === 'knife_holder'), []);
  assert.equal(replay.knifeScanTimingMeasured, true);
});

test('knife confirmation and hold time start after a second independent scan', () => {
  const frames = clip({ frames: 20, stepMs: 200, people: () => [person(100, 'standing')],
    knives: () => [heldKnife] }).map((frame) => ({ ...frame, knifeScan: {
    frameId: Math.floor(frame.timestampMs / 800),
    captureTimeMs: Math.floor(frame.timestampMs / 800) * 800, generation: 0,
  } }));
  const events = replayClip(frames).events.filter((event) => event.behavior === 'knife_holder');
  assert.equal(events.length, 1);
  assert.equal(events[0].captureTime, 2_000, 'second scan at 800ms, then the unchanged 1200ms hold timer');
});

test('unassessed, stale, future and previous-generation knife scans never become alerts', () => {
  const base = clip({ frames: 20, stepMs: 200, people: () => [person(100, 'standing')], knives: () => [heldKnife] });
  for (const kind of ['unassessed', 'stale', 'future', 'old-generation']) {
    const frames = base.map((frame, index) => ({ ...frame, cameraGeneration: 1,
      knifeScan: kind === 'unassessed' ? null : {
        frameId: index,
        captureTimeMs: frame.timestampMs + (kind === 'stale' ? -2_000 : kind === 'future' ? 1 : 0),
        generation: kind === 'old-generation' ? 0 : 1,
      },
    }));
    assert.deepEqual(replayClip(frames).events.filter((event) => event.behavior === 'knife_holder'), [], kind);
  }
});

test('a confirmed knife suppresses a phone box on the same blade as on the dashboard', () => {
  const replay = replayClip(clip({ frames: 20, stepMs: 200,
    people: () => [person(100, 'sitting')], phones: () => [heldPhone(100)], knives: () => [heldKnife] }));
  assert.equal(replay.events.filter((event) => event.behavior === 'knife_holder').length, 1);
  assert.deepEqual(replay.events.filter((event) => event.behavior === 'sitting_phone'), []);
  assert.equal(replay.knifeScanTimingMeasured, false, 'raw detections cannot claim measured worker timing');
});

test('recorded hand evidence can reject a geometrically held knife', () => {
  const replay = replayClip(clip({ frames: 20, stepMs: 200,
    people: () => [person(100, 'standing', { hands: [[{ x: 0, y: 0 }], [{ x: 800, y: 500 }]] })],
    knives: () => [heldKnife] }));
  assert.deepEqual(replay.events.filter((event) => event.behavior === 'knife_holder'), []);
});

test('a camera generation change discards the old knife confirmation and hold timer', () => {
  const frames = clip({ frames: 20, stepMs: 200, people: () => [person(100, 'standing')],
    knives: () => [heldKnife] }).map((frame) => {
    const generation = frame.timestampMs < 1_200 ? 0 : 1;
    const origin = generation ? 1_200 : 0;
    const scanTime = Math.floor((frame.timestampMs-origin) / 800) * 800 + origin;
    return { ...frame, cameraGeneration: generation, knifeScan: {
      frameId: (scanTime-origin) / 800, captureTimeMs: scanTime, generation,
    } };
  });
  const events = replayClip(frames).events.filter((event) => event.behavior === 'knife_holder');
  assert.equal(events.length, 1);
  assert.equal(events[0].captureTime, 3_200);
});

test('cảnh báo của hành vi chưa được gán nhãn không được tính là đúng', () => {
  const frames = clip({
    frames: 30,
    stepMs: 200,
    people: () => [person(10, 'sitting'), person(250, 'sitting'), person(490, 'sitting'), person(730, 'sitting')],
  });
  const { clips } = replayManifest(frames);
  const report = scoreReplay({ clips, groundTruth: [], annotatedBehaviors: ['sitting_phone'] });
  assert.ok(report.caveats.some((item) => /crowd/.test(item)), report.caveats.join(' | '));
});

test('không có ground truth tư thế thì không dựng confusion matrix', () => {
  const frames = clip({ frames: 5, stepMs: 200, people: () => [person(100, 'sitting')] });
  const { clips } = replayManifest(frames);
  const report = scoreReplay({ clips, groundTruth: [], annotatedBehaviors: [] });
  assert.equal(report.posture.confusion, null);
  assert.ok(report.caveats.some((item) => /confusion/.test(item)));
});

test('confusion matrix chấm nhãn đã ổn định, không phải nhãn thô từng khung', () => {
  const frames = clip({
    frames: 6,
    stepMs: 200,
    // One bad frame in the middle; the stabilizer should hold 'standing', so the
    // matrix must not record a standing->sitting error for it.
    people: (index) => [person(100, index === 3 ? 'sitting' : 'standing', { truthPosture: 'standing' })],
  });
  const { clips } = replayManifest(frames);
  const report = scoreReplay({ clips, groundTruth: [], annotatedBehaviors: [] });
  assert.ok(report.posture.confusion);
  assert.equal(report.posture.confusion!.standing.sitting, 0);
  assert.equal(report.posture.confusion!.standing.standing, 6);
});

test('replay áp dụng verdict pose giống production: người đứng giang tay không bị cảnh báo ngồi cầm điện thoại', () => {
  const standingPose = { posture: 'standing' as const, reason: 'standing-legs-extended' as const, kneeDrop: 0.9 };
  const boxOnly = replayClip(clip({
    frames: 20, stepMs: 200,
    people: () => [person(100, 'sitting')],
    phones: () => [heldPhone(100)],
  }));
  const withPose = replayClip(clip({
    frames: 20, stepMs: 200,
    people: () => [person(100, 'sitting', { pose: standingPose })],
    phones: () => [heldPhone(100)],
  }));
  assert.equal(boxOnly.events.filter((event) => event.behavior === 'sitting_phone').length, 1);
  assert.deepEqual(withPose.events.filter((event) => event.behavior === 'sitting_phone'), []);
  assert.equal(withPose.frames.at(-1)?.stabilizedPostures[0], 'standing');
});

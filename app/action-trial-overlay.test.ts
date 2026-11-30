import test from 'node:test';
import assert from 'node:assert/strict';
import { actionTrialOverlay } from './action-trial-overlay.ts';
import type { ActionTrialSnapshot } from './action-shadow-client.ts';
import type { Detection } from './vision-base.ts';

test('trial overlay labels only the matched visible person and leaves alert evidence untouched', () => {
  const people: Detection[] = [1, 2].map(trackId => ({x1:0,y1:0,x2:100,y2:200,score:0.9,classId:1,label:'Đứng',group:'posture',trackId}));
  const snapshot: ActionTrialSnapshot = {status:'ready',error:null,fallPreview:false,fallModel:'v1',summary:null,fallConfirmations:[],scores:[{
    trackId:1,captureTimeMs:1000,probabilities:{fighting:0,falling:0,running:0.95},detected:['running'],pending:[],checks:{},
  }]};
  const drawn=actionTrialOverlay(people,snapshot,1100);
  assert.match(drawn[0].label,/Nghi chạy.*thử/);
  const named = actionTrialOverlay(people, snapshot, 1100, (id) => id === 1 ? 'Mai' : 'Linh');
  assert.match(named[0].label, /Nghi chạy.*Mai/);
  assert.equal(named[1].label, 'Đứng');
  assert.equal(drawn[1].label,'Đứng');
  assert.equal(people[0].label,'Đứng');
  assert.equal(actionTrialOverlay(people,snapshot,3100)[0].label,'Đứng');
  assert.equal(actionTrialOverlay(people,{...snapshot,status:'stopped'},1100)[0].label,'Đứng');
  assert.equal(actionTrialOverlay(people,{...snapshot,scores:[{...snapshot.scores[0],detected:[],pending:['running']}]},1100)[0].label,'Đứng');

  const afterFall: ActionTrialSnapshot = {
    ...snapshot, scores: [],
    fallConfirmations: [{ episode: 1, trackId: 1, captureTimeMs: 1_000, probability: 0.9 }],
  };
  const fallOverlay = actionTrialOverlay(people, afterFall, 1_400);
  assert.match(fallOverlay[0].label, /Nghi té ngã/);
  assert.equal(fallOverlay[1].label, 'Đứng');
  assert.equal(actionTrialOverlay(people, afterFall, 3_001)[0].label, 'Đứng');
});

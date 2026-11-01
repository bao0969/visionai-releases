import test from 'node:test';
import assert from 'node:assert/strict';
import { actionTrialOverlay } from './action-trial-overlay.ts';
import type { ActionTrialSnapshot } from './action-shadow-client.ts';
import type { Detection } from './vision-base.ts';

test('trial overlay labels only the matched visible person and leaves alert evidence untouched', () => {
  const people: Detection[] = [1, 2].map(trackId => ({x1:0,y1:0,x2:100,y2:200,score:0.9,classId:1,label:'Đứng',group:'posture',trackId}));
  const snapshot: ActionTrialSnapshot = {status:'ready',error:null,summary:null,scores:[{
    trackId:1,captureTimeMs:1000,probabilities:{fighting:0,falling:0,running:0.95},detected:['running'],pending:[],checks:{},
  }]};
  const drawn=actionTrialOverlay(people,snapshot,1100);
  assert.match(drawn[0].label,/Nghi chạy.*thử/);
  assert.equal(drawn[1].label,'Đứng');
  assert.equal(people[0].label,'Đứng');
  assert.equal(actionTrialOverlay(people,snapshot,3100)[0].label,'Đứng');
  assert.equal(actionTrialOverlay(people,{...snapshot,status:'stopped'},1100)[0].label,'Đứng');
  assert.equal(actionTrialOverlay(people,{...snapshot,scores:[{...snapshot.scores[0],detected:[],pending:['running']}]},1100)[0].label,'Đứng');
});

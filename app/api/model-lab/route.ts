/**
 * Read the model lab: training jobs, candidates, and whether another training
 * run may start.
 *
 * Read-only, authenticated, `no-store`. Nothing here can start a job, promote a
 * candidate or touch a model asset — the mutating surface is the PATCH on a
 * single candidate, and even that stops at `approved`.
 */

import { NextRequest, NextResponse } from 'next/server.js';
import { countCandidatesByStatus } from '../../../lib/ai-review/candidate-store.ts';
import {
  countActiveJobs,
  listCandidateModels,
  listTrainingJobs,
} from '../../../lib/ai-review/model-lab-store.ts';
import { shouldStartTraining } from '../../../lib/ai-review/candidate-registry.ts';
import { respondWithStore } from '../../../lib/db/store-response.ts';
import { SESSION_COOKIE, verifySessionToken } from '../../../lib/session.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

export async function GET(request: NextRequest) {
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }
  return respondWithStore('model-lab', noStoreHeaders, async () => {
    const [jobs, candidates, activeJobs, reviewCounts] = await Promise.all([
      listTrainingJobs(20),
      listCandidateModels(20),
      countActiveJobs(),
      countCandidatesByStatus(),
    ]);
    const reviewedSamples = reviewCounts.accepted + reviewCounts.rejected;
    return NextResponse.json({
      jobs,
      candidates,
      activeJobs,
      reviewCounts,
      // Reported so an operator can see why training has not started, rather
      // than watching nothing happen.
      trainTrigger: shouldStartTraining({
        reviewedSamples,
        // Without a recorded last-dataset watermark this is the total, which is
        // conservative: it can only delay a run, never start one early.
        newSamplesSinceLastDataset: reviewedSamples,
        activeJobs,
      }),
    }, { headers: noStoreHeaders });
  });
}

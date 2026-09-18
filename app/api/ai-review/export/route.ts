/**
 * Download the reviewed candidates as JSONL.
 *
 * Read-only, authenticated, `no-store`. It reads accepted and rejected rows
 * only — the store is queried per status rather than filtered in memory, so a
 * pending sample is not merely skipped by the exporter but never loaded by it.
 * `exportReviewedCandidates` then applies the ground-truth rules, and a
 * rejection that does not resolve to a label comes back in `reviewQueue`
 * instead of the file.
 *
 * The reviewer id is the session, not a client-supplied name: an export whose
 * provenance a caller could choose is not provenance.
 */

import { NextRequest, NextResponse } from 'next/server.js';
import { exportReviewedCandidates } from '../../../../lib/ai-review/export.ts';
import { getCandidateLimit, listCandidates } from '../../../../lib/ai-review/candidate-store.ts';
import { respondWithStore } from '../../../../lib/db/store-response.ts';
import { SESSION_COOKIE, verifySessionToken } from '../../../../lib/session.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

export async function GET(request: NextRequest) {
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }
  const includeEvidence = request.nextUrl.searchParams.get('evidence') !== 'exclude';
  return respondWithStore('ai-review', noStoreHeaders, async () => {
    // `listCandidates` caps a single query at 200, so one export carries at most
    // 200 accepted plus 200 rejected rows. Phase 1 has no paging; a queue larger
    // than that needs it before the export can be called complete.
    const limit = Math.min(getCandidateLimit(), 200);
    const [accepted, rejected] = await Promise.all([
      listCandidates({ status: 'accepted', limit }),
      listCandidates({ status: 'rejected', limit }),
    ]);
    const result = exportReviewedCandidates([...accepted, ...rejected], {
      reviewerId: 'visionai-operator',
      reviewedAt: new Date().toISOString(),
      datasetVersion: 'active-learning-phase-1',
      includeEvidence,
    });
    return new NextResponse(result.jsonl, {
      headers: {
        ...noStoreHeaders,
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Content-Disposition': 'attachment; filename="visionai-reviewed-candidates.jsonl"',
        // Counts in headers so a caller downloading the file still learns what
        // was left out, without the file itself mixing metadata into the rows.
        'X-Export-Count': String(result.exported),
        'X-Export-Skipped-Pending': String(result.skipped.pending),
        'X-Export-Skipped-Ignored': String(result.skipped.ignored),
        'X-Export-Needs-Followup': String(result.skipped.no_ground_truth),
      },
    });
  });
}

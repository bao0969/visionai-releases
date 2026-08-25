import { NextResponse } from 'next/server';
import { getImouLiveUrl, validateImouMediaUrl } from '@/lib/imou';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

export async function GET() {
  try {
    // Validation only - deliberately no reachability probe. Contacting the
    // media node here put an unbounded network call in front of the whole
    // start-up flow, so a node that accepted the connection and then went
    // quiet hung the request until the platform killed it. hls.js already
    // has its own load timeouts and retries; let it do that work, and let
    // the media proxy report the reason when it fails.
    const target = validateImouMediaUrl(await getImouLiveUrl());
    return NextResponse.json(
      { hlsUrl: `/api/imou/media?url=${encodeURIComponent(target.href)}` },
      { headers },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Không thể kết nối Imou Cloud.';
    return NextResponse.json({ error: message }, { status: 502, headers });
  }
}

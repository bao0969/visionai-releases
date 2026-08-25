import { NextResponse } from 'next/server';
import { getImouLiveUrl } from '@/lib/imou';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

export async function GET() {
  try {
    const hlsUrl = await getImouLiveUrl();
    return NextResponse.json(
      { hlsUrl: `/api/imou/media?url=${encodeURIComponent(hlsUrl)}` },
      { headers },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Không thể kết nối Imou Cloud.';
    return NextResponse.json({ error: message }, { status: 502, headers });
  }
}

import { NextResponse } from 'next/server';
import { getImouLiveUrl, validateImouMediaUrl } from '@/lib/imou';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

/** hls.js reports whatever the proxy returns as a bare `manifestLoadError /
 * 502`, which hides the one thing worth knowing: why. Checking the playlist
 * here, before the player is handed the URL, turns every failure into a
 * sentence the operator can act on. It costs one request per session. */
async function assertPlaylistReachable(url: URL) {
  let response: Response;
  try {
    response = await fetch(url, { cache: 'no-store', redirect: 'manual' });
  } catch (error) {
    const cause = error instanceof Error ? error.message : 'lỗi mạng';
    throw new Error(`Không kết nối được node media Imou ${url.host} (${cause}).`);
  }
  // Only the status matters, so release the connection instead of leaving an
  // unread body pinned for the lifetime of the function.
  const { status } = response;
  await response.body?.cancel().catch(() => {});
  // A redirect is normal here; only a real error status means the stream that
  // bindDeviceLive just reported is not actually servable.
  if (status >= 400) {
    throw new Error(`Node media Imou ${url.host} từ chối luồng (HTTP ${status}).`);
  }
}

export async function GET() {
  try {
    const target = validateImouMediaUrl(await getImouLiveUrl());
    await assertPlaylistReachable(target);
    return NextResponse.json(
      { hlsUrl: `/api/imou/media?url=${encodeURIComponent(target.href)}` },
      { headers },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Không thể kết nối Imou Cloud.';
    return NextResponse.json({ error: message }, { status: 502, headers });
  }
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { clock, describeWindow } from './messenger-window';

type Status = Readonly<{
  token: boolean;
  webhook: boolean;
  paired: boolean;
  recipientFrom: 'env' | 'pairing' | null;
  pairedAt: string | null;
  lastMessageAt: string | null;
  windowEndsAt: string | null;
  pairingExpiresAt: string | null;
}>;

async function fetchStatus(): Promise<Status | null> {
  try {
    const response = await fetch('/api/messenger', { cache: 'no-store', credentials: 'same-origin' });
    return response.ok ? await response.json() as Status : null;
  } catch {
    return null;
  }
}

export default function MessengerPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const next = await fetchStatus();
    if (next) setStatus(next); else setMessage('Chưa đọc được trạng thái Messenger.');
    return next;
  }, []);

  useEffect(() => {
    let alive = true;
    void fetchStatus().then((next) => { if (alive && next) setStatus(next); });
    return () => { alive = false; };
  }, []);

  // While a code is out, look for the pairing every few seconds.
  useEffect(() => {
    if (!code) return;
    const timer = window.setInterval(() => {
      void refresh().then((next) => {
        if (next?.paired && next.recipientFrom === 'pairing' && next.pairedAt && Date.parse(next.pairedAt) > Date.parse(code.expiresAt) - 11 * 60_000) {
          setCode(null);
          setMessage('Đã ghép nối. Bấm "Gửi tin thử" để chắc chắn Messenger nhận được.');
        } else if (Date.parse(code.expiresAt) < Date.now()) {
          setCode(null);
          setMessage('Mã đã hết hạn. Tạo mã mới để thử lại.');
        }
      });
    }, 4_000);
    return () => window.clearInterval(timer);
  }, [code, refresh]);

  async function call(method: 'POST' | 'DELETE', body?: unknown) {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch('/api/messenger', {
        method, credentials: 'same-origin', cache: 'no-store',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
      return { ok: response.ok, payload };
    } catch {
      return { ok: false, payload: { error: 'Mất kết nối.' } };
    } finally {
      setBusy(false);
    }
  }

  const ready = Boolean(status?.token && status?.webhook);
  return (
    <section className="action-trial known-people" aria-labelledby="messenger-heading">
      <div className="action-trial-heading">
        <h3 id="messenger-heading">Cảnh báo qua Messenger (Page Vision)</h3>
      </div>
      {!status ? <p className="action-trial-status">Đang đọc trạng thái…</p> : (
        <>
          <p className="action-trial-status">
            {!ready ? 'Máy chủ chưa được cấu hình Messenger.'
              : status.paired ? `Đã ghép nối${status.pairedAt ? ` lúc ${clock(status.pairedAt)}` : ''}.` : 'Chưa ghép nối người nhận.'}
          </p>
          {!ready && (
            <p className="known-people-note">
              Cần đặt trên Vercel: <code>MESSENGER_PAGE_ACCESS_TOKEN</code> {status.token ? '✓' : '✗'},{' '}
              <code>MESSENGER_APP_SECRET</code> và <code>MESSENGER_VERIFY_TOKEN</code> {status.webhook ? '✓' : '✗'}, rồi khai báo webhook
              <code> https://visionai-vn.vercel.app/api/messenger/webhook</code> trong ứng dụng Meta (xem docs/messenger-setup.md).
            </p>
          )}
          {ready && <p className="known-people-note">{describeWindow(status)}</p>}
          {code && (
            <p className="known-people-message" role="status">
              Mở Messenger, nhắn cho Page <strong>Vision</strong> đúng mã: <strong className="messenger-code">{code.code}</strong>
              {' '}(hết hạn lúc {clock(code.expiresAt)}). Trang này tự cập nhật khi ghép nối xong.
            </p>
          )}
          <div className="known-people-actions">
            <button type="button" className="kp-button kp-primary" disabled={busy || !ready} onClick={async () => {
              const { ok, payload } = await call('POST', { action: 'pair' });
              if (ok && typeof payload.code === 'string') setCode({ code: payload.code, expiresAt: String(payload.expiresAt) });
              else setMessage(String(payload.error ?? 'Không tạo được mã.'));
            }}>{status.paired ? 'Ghép nối lại' : 'Tạo mã ghép nối'}</button>
            <button type="button" className="kp-button" disabled={busy || !status.paired || !status.token} onClick={async () => {
              const { ok, payload } = await call('POST', { action: 'test' });
              setMessage(ok ? 'Đã gửi tin thử. Kiểm tra Messenger.' : String(payload.error ?? 'Không gửi được tin thử.'));
            }}>Gửi tin thử</button>
            {status.recipientFrom === 'pairing' && (
              <button type="button" className="kp-button" disabled={busy} onClick={async () => {
                if (!window.confirm('Huỷ ghép nối Messenger? Cảnh báo sẽ chỉ còn gửi qua Telegram.')) return;
                const { ok } = await call('DELETE');
                setMessage(ok ? 'Đã huỷ ghép nối.' : 'Không huỷ được.');
                void refresh();
              }}>Huỷ ghép nối</button>
            )}
          </div>
          {message && <p className="known-people-message" role="status">{message}</p>}
        </>
      )}
    </section>
  );
}

import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const VERSION = 'v1';
const AAD = Buffer.from('visionai-media-ticket:v1', 'utf8');
const TICKET_TTL_MS = 5 * 60 * 1000;
const MAX_UPSTREAM_URL_LENGTH = 8_192;
const MAX_TICKET_LENGTH = 16_384;

type TicketPayload = {
  v: 1;
  u: string;
  e: number;
  s: string;
};

function encryptionKey() {
  const secret = process.env.VISIONAI_SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('Máy chủ chưa được cấu hình khóa bảo mật hợp lệ.');
  }
  return createHash('sha256')
    .update('visionai-media-ticket-key\0', 'utf8')
    .update(secret, 'utf8')
    .digest();
}

/**
 * Bind to when the session began, never to the token string.
 *
 * The session cookie is re-minted every 60 seconds by the dashboard heartbeat
 * (`/api/auth/session`), and each renewal carries a fresh `expiresAt` and a
 * fresh random nonce — so the token's *value* changes minute by minute while
 * the session itself continues. Binding to that value made every outstanding
 * ticket, including the one the player uses to refresh its HLS playlist, die
 * on the next heartbeat: a 502 burst every ~60s, six retries against a ticket
 * that could never work again, then a full stream rebuild. `issuedAt` is
 * preserved across renewals (see createSessionToken), so it identifies the
 * session without tracking the rotation.
 */
function sessionBinding(sessionIssuedAt: number) {
  if (!Number.isSafeInteger(sessionIssuedAt) || sessionIssuedAt <= 0) {
    throw new Error('Phiên đăng nhập không hợp lệ.');
  }
  return createHash('sha256')
    .update('visionai-media-ticket-session\0', 'utf8')
    .update(String(sessionIssuedAt), 'utf8')
    .digest('base64url');
}

function sameBinding(left: string, right: string) {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Encrypt an upstream media URL before it crosses the browser boundary.
 *
 * The browser only receives a short-lived authenticated ciphertext. The ticket
 * is additionally bound to the current signed VisionAI session, so copying it
 * to another authenticated browser session is not enough to replay it.
 */
export function issueMediaTicket(upstreamUrl: string, sessionIssuedAt: number) {
  if (!upstreamUrl || upstreamUrl.length > MAX_UPSTREAM_URL_LENGTH) {
    throw new Error('Đường dẫn media không hợp lệ.');
  }

  const payload: TicketPayload = {
    v: 1,
    u: upstreamUrl,
    e: Date.now() + TICKET_TTL_MS,
    s: sessionBinding(sessionIssuedAt),
  };
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(AAD);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  // Some build environments expose the crypto return values as Uint8Array in
  // their ambient types. Normalize them to Buffer so base64url encoding has the
  // same runtime and TypeScript behaviour everywhere.
  return `${VERSION}.${Buffer.from(iv).toString('base64url')}.${Buffer.from(tag).toString('base64url')}.${encrypted.toString('base64url')}`;
}

/** Decrypt and authenticate a browser-supplied media ticket. */
export function openMediaTicket(ticket: string, sessionIssuedAt: number) {
  if (!ticket || ticket.length > MAX_TICKET_LENGTH) throw new Error('Media ticket không hợp lệ.');
  const [version, ivText, tagText, encryptedText, extra] = ticket.split('.');
  if (version !== VERSION || !ivText || !tagText || !encryptedText || extra) {
    throw new Error('Media ticket không hợp lệ.');
  }

  try {
    const iv = Buffer.from(ivText, 'base64url');
    const tag = Buffer.from(tagText, 'base64url');
    const encrypted = Buffer.from(encryptedText, 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || encrypted.length === 0) {
      throw new Error('invalid ticket shape');
    }

    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    const payload = JSON.parse(plaintext) as Partial<TicketPayload>;
    const now = Date.now();

    if (payload.v !== 1
      || typeof payload.u !== 'string'
      || payload.u.length === 0
      || payload.u.length > MAX_UPSTREAM_URL_LENGTH
      || typeof payload.e !== 'number'
      || !Number.isFinite(payload.e)
      || payload.e <= now
      || payload.e > now + TICKET_TTL_MS + 60_000
      || typeof payload.s !== 'string'
      || !sameBinding(payload.s, sessionBinding(sessionIssuedAt))) {
      throw new Error('invalid ticket payload');
    }
    return payload.u;
  } catch {
    throw new Error('Media ticket không hợp lệ hoặc đã hết hạn.');
  }
}

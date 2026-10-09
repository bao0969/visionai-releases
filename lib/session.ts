const encoder = new TextEncoder();

// __Host- cookies cannot be scoped to another domain or path by a hostile subdomain.
export const SESSION_COOKIE = '__Host-visionai_session';
// Idle timeout: an unattended dashboard still locks itself after half an hour.
export const SESSION_MAX_AGE_SECONDS = 30 * 60;
// Ceiling on renewals. Without one, sliding the window would mean a tab left
// open never needs the password again; with one, monitoring can run a full
// shift uninterrupted and still ends at a bounded point.
export const SESSION_ABSOLUTE_MAX_AGE_SECONDS = 12 * 60 * 60;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

// The proxy verifies a token on every request, so the imported key is kept for
// as long as the secret it was made from is still the configured one.
let cachedKey: { secret: string; key: Promise<CryptoKey> } | null = null;

async function getSigningKey(): Promise<CryptoKey | null> {
  const secret = process.env.VISIONAI_SESSION_SECRET;
  if (!secret || secret.length < 32) return null;
  if (cachedKey?.secret !== secret) {
    const key = crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    );
    cachedKey = { secret, key };
    // A failed import is not kept: the next call tries again.
    key.catch(() => { if (cachedKey?.key === key) cachedKey = null; });
  }
  return cachedKey.key;
}

/** `issuedAt` is carried in the token so a renewal cannot quietly extend the
 * absolute ceiling: renewing reuses the original value rather than starting a
 * new one. It is inside the signed payload, so it cannot be edited. */
export async function createSessionToken(issuedAt = Date.now()): Promise<string> {
  const key = await getSigningKey();
  if (!key) throw new Error('VISIONAI_SESSION_SECRET is not configured securely.');

  const expiresAt = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  const nonce = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(18)));
  const payload = `${issuedAt}.${expiresAt}.${nonce}`;
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return `${payload}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

/** Returns when the session originally began, or null if the token is not
 * valid. Callers that only need a yes/no answer should use
 * verifySessionToken; this exists for the renewal path, which has to know how
 * old the session is before deciding whether it may be extended. */
export async function readSessionToken(token: string | undefined): Promise<{ issuedAt: number } | null> {
  if (!token || token.length > 256) return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;

  const [issuedAtText, expiresAtText, nonce, signatureText] = parts;
  const now = Date.now();
  const issuedAt = Number(issuedAtText);
  const expiresAt = Number(expiresAtText);
  if (!Number.isFinite(expiresAt) || expiresAt <= now
      || expiresAt > now + SESSION_MAX_AGE_SECONDS * 1000
      // A minute of tolerance: clocks on two serverless instances can disagree
      // slightly, and that must not read as a forged future timestamp.
      || !Number.isFinite(issuedAt) || issuedAt > now + 60_000
      || now >= issuedAt + SESSION_ABSOLUTE_MAX_AGE_SECONDS * 1000
      || !/^[A-Za-z0-9_-]{20,40}$/.test(nonce)
      || !/^[A-Za-z0-9_-]{40,60}$/.test(signatureText)) return null;

  try {
    const key = await getSigningKey();
    if (!key) return null;
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      base64UrlToBytes(signatureText),
      encoder.encode(`${issuedAtText}.${expiresAtText}.${nonce}`),
    );
    return valid ? { issuedAt } : null;
  } catch {
    return null;
  }
}

export async function verifySessionToken(token: string | undefined): Promise<boolean> {
  return (await readSessionToken(token)) !== null;
}

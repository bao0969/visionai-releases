const encoder = new TextEncoder();

// __Host- cookies cannot be scoped to another domain or path by a hostile subdomain.
export const SESSION_COOKIE = '__Host-visionai_session';
export const SESSION_MAX_AGE_SECONDS = 30 * 60;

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

async function getSigningKey(): Promise<CryptoKey | null> {
  const secret = process.env.VISIONAI_SESSION_SECRET;
  if (!secret || secret.length < 32) return null;
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function createSessionToken(): Promise<string> {
  const key = await getSigningKey();
  if (!key) throw new Error('VISIONAI_SESSION_SECRET is not configured securely.');

  const expiresAt = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  const nonce = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(18)));
  const payload = `${expiresAt}.${nonce}`;
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return `${payload}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

export async function verifySessionToken(token: string | undefined): Promise<boolean> {
  if (!token || token.length > 256) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;

  const [expiresAtText, nonce, signatureText] = parts;
  const expiresAt = Number(expiresAtText);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()
      || expiresAt > Date.now() + SESSION_MAX_AGE_SECONDS * 1000
      || !/^[A-Za-z0-9_-]{20,40}$/.test(nonce)
      || !/^[A-Za-z0-9_-]{40,60}$/.test(signatureText)) return false;

  try {
    const key = await getSigningKey();
    if (!key) return false;
    return crypto.subtle.verify(
      'HMAC',
      key,
      base64UrlToBytes(signatureText),
      encoder.encode(`${expiresAtText}.${nonce}`),
    );
  } catch {
    return false;
  }
}

import { pbkdf2 as deriveKey, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const pbkdf2 = promisify(deriveKey);

export async function verifyPassword(password: string): Promise<boolean> {
  const encoded = process.env.VISIONAI_PASSWORD_HASH;
  if (!encoded || password.length > 256) return false;

  const [algorithm, iterationsText, saltText, expectedText] = encoded.split(':');
  if (algorithm !== 'pbkdf2-sha256') return false;

  const iterations = Number(iterationsText);
  if (!Number.isSafeInteger(iterations) || iterations < 210_000) return false;

  try {
    const salt = Buffer.from(saltText, 'base64url');
    const expected = Buffer.from(expectedText, 'base64url');
    if (salt.length < 16 || expected.length !== 32) return false;
    const actual = await pbkdf2(password, salt, iterations, expected.length, 'sha256');
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

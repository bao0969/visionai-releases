import { isIP } from 'node:net';

type HeaderReader = Pick<Headers, 'get'>;
type RuntimeEnvironment = Readonly<{
  NODE_ENV?: string;
  VERCEL?: string;
  CF_PAGES?: string;
  VISIONAI_TRUST_CLOUDFLARE?: string;
}>;

export type ClientAddressResult =
  | Readonly<{ trusted: true; address: string }>
  | Readonly<{ trusted: false; error: string }>;

function singleIp(value: string | null) {
  if (!value || value.includes(',')) return null;
  const candidate = value.trim();
  return isIP(candidate) ? candidate : null;
}

/**
 * Never fall back to a generic forwarding header in production. Those headers
 * are safe only when a known hosting edge overwrites them.
 */
export function trustedClientAddress(
  headers: HeaderReader,
  environment: RuntimeEnvironment = process.env,
): ClientAddressResult {
  if (environment.VERCEL === '1') {
    const address = singleIp(headers.get('x-vercel-forwarded-for'));
    return address
      ? { trusted: true, address }
      : { trusted: false, error: 'Thiếu địa chỉ máy khách đã được Vercel xác thực.' };
  }

  if (environment.CF_PAGES === '1' || environment.VISIONAI_TRUST_CLOUDFLARE === '1') {
    const address = singleIp(headers.get('cf-connecting-ip'));
    return address
      ? { trusted: true, address }
      : { trusted: false, error: 'Thiếu địa chỉ máy khách đã được Cloudflare xác thực.' };
  }

  if (environment.NODE_ENV !== 'production') {
    return { trusted: true, address: 'local-development' };
  }
  return {
    trusted: false,
    error: 'Máy chủ chưa được cấu hình để tin cậy nguồn địa chỉ máy khách.',
  };
}

/** Enforce the byte ceiling on the stream itself: Content-Length is only a hint. */
export class RequestBodyError extends Error {
  readonly status: 400 | 413;
  constructor(status: 400 | 413) {
    super(status === 413 ? 'Dữ liệu yêu cầu quá lớn.' : 'Dữ liệu yêu cầu không hợp lệ.');
    this.name = 'RequestBodyError';
    this.status = status;
  }
}

type BodyRequest = Pick<Request, 'headers' | 'body'>;

export function bodyErrorStatus(error: unknown): 400 | 413 {
  return error instanceof RequestBodyError ? error.status : 400;
}

export async function readBoundedBody(request: BodyRequest, maxBytes: number): Promise<Uint8Array> {
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared)
    || !Number.isSafeInteger(Number(declared)) || Number(declared) > maxBytes)) {
    throw new RequestBodyError(413);
  }
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        // Do not wait for an untrusted sender's cancellation acknowledgement.
        void reader.cancel().catch(() => undefined);
        throw new RequestBodyError(413);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export async function readJsonBody(request: BodyRequest, maxBytes: number): Promise<unknown> {
  const bytes = await readBoundedBody(request, maxBytes);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch { throw new RequestBodyError(400); }
}

export async function readJsonObject(request: BodyRequest, maxBytes: number): Promise<Record<string, unknown>> {
  const value = await readJsonBody(request, maxBytes);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new RequestBodyError(400);
  return value as Record<string, unknown>;
}

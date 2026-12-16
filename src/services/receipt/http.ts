// Small HTTP helper for the public bank receipt endpoints.
//
// Render's outbound link to Ethiopian hosts can be slow, so every request gets
// a generous timeout and two retries. Transient transport errors (timeouts,
// resets, 429/502/503/504) are retried; a definite 404/500 answer is returned
// straight away because it means "this receipt does not exist".

const DEFAULT_TIMEOUT_MS = Number(process.env.RECEIPT_HTTP_TIMEOUT_MS || 25_000);
const DEFAULT_RETRIES = Math.max(0, Number(process.env.RECEIPT_HTTP_RETRIES ?? 2));

export interface HttpTextResult {
  status: number;
  text: string;
  contentType: string;
}

export interface HttpBufferResult {
  status: number;
  buffer: Buffer;
  contentType: string;
}

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function timeoutFor(timeoutMs?: number): number {
  const value = Number(timeoutMs ?? DEFAULT_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TIMEOUT_MS;
}

async function requestRaw(
  url: string,
  options: { headers?: Record<string, string>; timeoutMs?: number; retries?: number } = {}
): Promise<Response> {
  const attempts = Math.max(1, Number(options.retries ?? DEFAULT_RETRIES) + 1);
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let response: Response | null = null;
    try {
      response = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutFor(options.timeoutMs)),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: '*/*',
          'Accept-Language': 'en-US,en;q=0.9',
          ...(options.headers || {})
        }
      });

      if (RETRYABLE_STATUS.has(response.status) && attempt < attempts) {
        await sleep(400 * attempt);
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await sleep(400 * attempt);
        continue;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Receipt request failed');
}

export async function fetchText(
  url: string,
  options: { headers?: Record<string, string>; timeoutMs?: number; retries?: number } = {}
): Promise<HttpTextResult> {
  const response = await requestRaw(url, options);
  const text = await response.text();
  return {
    status: response.status,
    text,
    contentType: response.headers.get('content-type') || ''
  };
}

export async function fetchBuffer(
  url: string,
  options: { headers?: Record<string, string>; timeoutMs?: number; retries?: number } = {}
): Promise<HttpBufferResult> {
  const response = await requestRaw(url, options);
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    buffer,
    contentType: response.headers.get('content-type') || ''
  };
}

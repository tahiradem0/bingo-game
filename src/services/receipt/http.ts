// Small HTTP helper for the public bank receipt endpoints.
//
// Render's outbound link to Ethiopian hosts can be slow or blocked, so every
// request gets a generous timeout and two retries. Transient transport errors
// (timeouts, resets, 429/502/503/504) are retried; a definite 404/500 answer is
// returned straight away because it means "this receipt does not exist".
//
// Optional relay: when RECEIPT_RELAY_URL is set, the request goes through that
// relay first and falls back to the direct link. The relay is fully automatic;
// neither the player nor the admin has to do anything. A relay URL can be
// "https://relay.example.com/?url={url}" or "https://relay.example.com"
// (the target is then sent as ?url=...). Pages on a non-standard port (for
// example the CBE PDF host on :100) skip the relay because most relay hosts
// only allow ports 80 and 443.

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

const RETRYABLE_STATUS = new Set([429, 502, 503, 504, 520, 521, 522, 523, 524]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function timeoutFor(timeoutMs?: number): number {
  const value = Number(timeoutMs ?? DEFAULT_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TIMEOUT_MS;
}

// Build a relay/proxy URL from a template. A template can be
// "https://relay.example/?url={url}" or "https://relay.example" (target is
// appended as ?url=...). Real forward proxies on ports other than 80/443 are
// not supported by fetch, so targets on such ports skip the relay.
export function relayUrlFromTemplate(template: string, target: string, skipNonStandardPort = true): string | null {
  const clean = String(template || '').trim();
  if (!clean) return null;

  try {
    const parsed = new URL(target);
    if (skipNonStandardPort && parsed.port && parsed.port !== '443' && parsed.port !== '80') {
      return null;
    }
  } catch {
    return null;
  }

  const encoded = encodeURIComponent(target);
  if (clean.includes('{url}')) return clean.replace(/\{url\}/g, encoded);
  return `${clean}${clean.includes('?') ? '&' : '?'}url=${encoded}`;
}

export function relayUrlFor(target: string, proxyTemplate?: string): string | null {
  const template = String(proxyTemplate || process.env.RECEIPT_RELAY_URL || '').trim();
  return relayUrlFromTemplate(template, target);
}

export function receiptCandidateUrls(url: string, proxyUrl?: string): string[] {
  let isTelebirrHost = false;
  try {
    isTelebirrHost = new URL(url).hostname === 'transactioninfo.ethiotelecom.et';
  } catch {
    isTelebirrHost = false;
  }
  const templates = [
    String(proxyUrl || '').trim(),
    isTelebirrHost ? String(process.env.TELEBIRR_PROXY_URL || '').trim() : '',
    String(process.env.RECEIPT_RELAY_URL || '').trim()
  ].filter(Boolean);
  const list: string[] = [];
  for (const template of templates) {
    const relay = relayUrlFromTemplate(template, url);
    if (relay && !list.includes(relay)) list.push(relay);
  }
  if (!list.includes(url)) list.push(url);
  return list;
}

// A relay error (403 from the relay, 502 from the bank through the relay, ...)
// falls back to the direct link. A real 200 or a definite 404 stops here.
async function requestRaw(
  url: string,
  options: { headers?: Record<string, string>; timeoutMs?: number; retries?: number; proxyUrl?: string } = {}
): Promise<Response> {
  const candidates = receiptCandidateUrls(url, options.proxyUrl);
  const attempts = Math.max(1, Number(options.retries ?? DEFAULT_RETRIES) + 1);
  let lastError: unknown = null;

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    if (!candidate) continue;
    const hasFallback = index < candidates.length - 1;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      let response: Response;
      try {
        response = await fetch(candidate, {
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
      } catch (error) {
        lastError = error;
        if (attempt < attempts) {
          await sleep(400 * attempt);
          continue;
        }
        break;
      }

      if (response.status === 200 || response.status === 404) return response;

      const retry = RETRYABLE_STATUS.has(response.status);
      if (retry && attempt < attempts) {
        await sleep(400 * attempt);
        continue;
      }
      // Another candidate (the direct link after the relay) may still work.
      if (hasFallback) {
        lastError = new Error(`Receipt request returned ${response.status}`);
        break;
      }
      return response;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Receipt request failed');
}

// Check a configured Telebirr proxy with one real request. A clear answer lets
// the super admin know if the relay can reach the Telebirr receipt host.
export async function probeTelebirrProxy(
  proxyUrl: string,
  target = 'https://transactioninfo.ethiotelecom.et/receipt/0000000000'
): Promise<{ ok: boolean; status: number | null; message: string }> {
  const relay = relayUrlFromTemplate(proxyUrl, target);
  if (!relay) {
    return { ok: false, status: null, message: 'The Telebirr proxy URL is not valid.' };
  }

  try {
    const response = await fetch(relay, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(15_000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: '*/*'
      }
    });
    const text = await response.text().catch(() => '');
    if (response.status === 404) {
      return {
        ok: true,
        status: 404,
        message: 'Proxy reached Telebirr. The test receipt number was not found, which is expected.'
      };
    }
    if (response.status === 200) {
      const looksLikeTelebirr = /telebirr|this request is not correct|invoice/i.test(text);
      return looksLikeTelebirr
        ? { ok: true, status: 200, message: 'Proxy works. It reached the Telebirr receipt page.' }
        : {
            ok: false,
            status: 200,
            message: 'The proxy answered, but the reply is not a Telebirr receipt page. Check the proxy URL format.'
          };
    }
    return {
      ok: false,
      status: response.status,
      message: `Proxy answered HTTP ${response.status}. It could not reach Telebirr.`
    };
  } catch (error: any) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return {
      ok: false,
      status: null,
      message: timedOut
        ? 'Proxy test timed out after 15 seconds. Check the proxy URL.'
        : 'The proxy could not be reached. Check the proxy URL.'
    };
  }
}

export async function fetchText(
  url: string,
  options: { headers?: Record<string, string>; timeoutMs?: number; retries?: number; proxyUrl?: string } = {}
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
  options: { headers?: Record<string, string>; timeoutMs?: number; retries?: number; proxyUrl?: string } = {}
): Promise<HttpBufferResult> {
  const response = await requestRaw(url, options);
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    buffer,
    contentType: response.headers.get('content-type') || ''
  };
}

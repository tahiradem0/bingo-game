// Automatic relay for bank receipt pages.
//
// Deploy this file as a Cloudflare Worker (free plan). Then set the server
// variable RECEIPT_RELAY_URL to the Worker URL, for example
//   RECEIPT_RELAY_URL=https://relax-bingo-receipt-relay.<name>.workers.dev
// The server sends the receipt page as ?url=... and the Worker returns the
// page with the same status code. Only the receipt hosts below are allowed.

const ALLOWED_HOSTS = new Set([
  'transactioninfo.ethiotelecom.et',
  'mb.cbe.com.et',
  'apps.cbe.com.et',
  'cs.bankofabyssinia.com'
]);

export default {
  async fetch(request) {
    const target = new URL(request.url).searchParams.get('url');
    if (!target) {
      return new Response('Receipt relay is running', { status: 200 });
    }

    let parsed;
    try {
      parsed = new URL(target);
    } catch {
      return new Response('Bad url', { status: 400 });
    }

    if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) {
      return new Response('Host not allowed', { status: 403 });
    }

    const headers = new Headers();
    for (const name of ['accept', 'accept-language', 'x-app-id', 'x-app-version']) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    headers.set('user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');

    try {
      const response = await fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'follow',
        headers,
        cf: { cacheTtl: 0 }
      });
      const body = await response.arrayBuffer();
      const out = new Headers();
      out.set('content-type', response.headers.get('content-type') || 'application/octet-stream');
      return new Response(body, { status: response.status, headers: out });
    } catch {
      return new Response('Relay could not reach the bank', { status: 502 });
    }
  }
};

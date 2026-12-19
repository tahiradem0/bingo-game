import crypto from 'crypto';
import { config } from './config';

interface SessionPayload {
  sub: string;
  exp: number;
}

export function signSession(
  telegramId: string,
  ttlSeconds: number = config.sessionTtlSeconds
): string | null {
  if (!config.sessionSecret) return null;
  const payload = Buffer.from(
    JSON.stringify({
      sub: telegramId,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds
    })
  ).toString('base64url');
  const signature = crypto
    .createHmac('sha256', config.sessionSecret)
    .update(payload)
    .digest('hex');
  return `${payload}.${signature}`;
}

export function verifySession(token: string | undefined): string | null {
  if (!token || !config.sessionSecret) return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;

  const expected = crypto
    .createHmac('sha256', config.sessionSecret)
    .update(payload)
    .digest('hex');
  const providedBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (providedBuffer.length !== expectedBuffer.length) return null;
  if (!crypto.timingSafeEqual(providedBuffer, expectedBuffer)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed?.sub || typeof parsed.exp !== 'number') return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return String(parsed.sub);
  } catch {
    return null;
  }
}

import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { verifySession } from '../session';

interface TelegramUser {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
}

interface TelegramIdentity {
  telegramId: string;
  user: TelegramUser | null;
}

function parseInitData(initData: string): { telegramId: string; user: TelegramUser | null } | null {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;

  params.delete('hash');

  const keys = Array.from(params.keys()).sort();
  const dataCheckString = keys.map((key) => `${key}=${params.get(key)}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(config.telegramBotToken).digest();
  const expectedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const provided = Buffer.from(hash, 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
    return null;
  }

  const authDate = Number(params.get('auth_date') || 0);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate <= 0 || now - authDate > config.initDataMaxAgeSeconds) {
    return null;
  }
  if (authDate - now > 300) {
    return null;
  }

  const userString = params.get('user');
  if (!userString) return null;

  let user: TelegramUser;
  try {
    user = JSON.parse(userString) as TelegramUser;
  } catch {
    return null;
  }
  if (!user || !user.id) return null;

  return { telegramId: String(user.id), user };
}

function applyIdentity(req: Request, identity: TelegramIdentity) {
  (req as any).telegramId = identity.telegramId;
  (req as any).telegramUser = identity.user;
}

function devBypass(req: Request): boolean {
  if (!config.devAuthBypass) return false;
  const headerId = req.headers['x-telegram-id'];
  if (typeof headerId !== 'string' || !headerId) return false;
  applyIdentity(req, { telegramId: headerId, user: null });
  return true;
}

/**
 * Required auth. Identity comes exclusively from signed Telegram initData.
 * The x-telegram-id header is never trusted on protected routes.
 */
export function verifyTelegramWebAppData(req: Request, res: Response, next: NextFunction) {
  if (devBypass(req)) return next();

  // Long-lived signed session token issued after a verified initData exchange.
  const sessionHeader = req.headers['x-session-token'];
  if (typeof sessionHeader === 'string' && sessionHeader) {
    const telegramId = verifySession(sessionHeader);
    if (telegramId) {
      applyIdentity(req, { telegramId, user: null });
      return next();
    }
  }

  if (!config.telegramBotToken) {
    return res.status(503).json({ error: 'Telegram authentication is not configured on the server.' });
  }

  const initData = req.headers['x-telegram-init-data'];
  if (typeof initData !== 'string' || !initData) {
    return res.status(401).json({ error: 'Unauthorized: missing Telegram init data.' });
  }

  try {
    const identity = parseInitData(initData);
    if (!identity) {
      return res.status(401).json({ error: 'Unauthorized: invalid or expired Telegram session.' });
    }
    applyIdentity(req, identity);
    return next();
  } catch (error) {
    console.error('Telegram auth verification failed:', error);
    return res.status(401).json({ error: 'Unauthorized: failed to verify Telegram session.' });
  }
}

/**
 * Optional auth for public game state. If valid initData is present the request
 * is treated as a signed-in user; otherwise it continues as a guest.
 */
export function optionalTelegramAuth(req: Request, _res: Response, next: NextFunction) {
  const sessionHeader = req.headers['x-session-token'];
  if (typeof sessionHeader === 'string' && sessionHeader) {
    const telegramId = verifySession(sessionHeader);
    if (telegramId) {
      applyIdentity(req, { telegramId, user: null });
      return next();
    }
  }

  const initData = req.headers['x-telegram-init-data'];
  if (typeof initData === 'string' && initData && config.telegramBotToken) {
    try {
      const identity = parseInitData(initData);
      if (identity) applyIdentity(req, identity);
    } catch {
      // Guests still get public game state.
    }
  } else if (devBypass(req)) {
    // Development identity applied above.
  }
  return next();
}

export function getRequester(req: Request): { telegramId: string; user: TelegramUser | null } | null {
  const telegramId = (req as any).telegramId as string | undefined;
  if (!telegramId) return null;
  return { telegramId, user: ((req as any).telegramUser as TelegramUser | null) || null };
}

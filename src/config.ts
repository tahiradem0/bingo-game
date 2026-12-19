import 'dotenv/config';

const isProduction = process.env.NODE_ENV === 'production';

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function csv(name: string): string[] {
  return (process.env[name] || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

export const config = {
  isProduction,
  port: num('PORT', 3000),
  allowedOrigins: csv('ALLOWED_ORIGINS'),
  backendUrl: (process.env.BACKEND_URL || '').replace(/\/$/, ''),
  frontendUrl: process.env.FRONTEND_URL || '',
  miniAppUrl: process.env.MINI_APP_URL || '',

  telegramBotToken: (process.env.TELEGRAM_BOT_TOKEN || '').trim(),

  chapaSecretKey: (process.env.CHAPA_SECRET_KEY || '').trim(),
  chapaTestSecretKey: (process.env.CHAPA_TEST_SECRET_KEY || '').trim(),
  chapaWebhookSecret: (process.env.CHAPA_WEBHOOK_SECRET || '').trim(),
  allowMockDeposits: !isProduction && process.env.ALLOW_MOCK_DEPOSITS === 'true',

  // Super admin owns payment mode and manual deposit checks. Send this value
  // only to the person who runs payments.
  superAdminPassword: process.env.SUPER_ADMIN_PASSWORD || 'onlyme!',
  superAdminSessionSecret:
    process.env.SUPER_ADMIN_SESSION_SECRET ||
    `${process.env.SUPER_ADMIN_PASSWORD || 'onlyme!'}|superadmin`,

  adminPassword: process.env.ADMIN_PASSWORD || '',
  adminSessionSecret: process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASSWORD || '',
  adminTelegramIds: csv('ADMIN_TELEGRAM_IDS'),
  adminSessionTtlSeconds: num('ADMIN_SESSION_TTL_SECONDS', 8 * 60 * 60),

  initDataMaxAgeSeconds: num('INIT_DATA_MAX_AGE_SECONDS', 60 * 60),
  sessionSecret: process.env.AUTH_SESSION_SECRET || process.env.TELEGRAM_BOT_TOKEN || '',
  sessionTtlSeconds: num('AUTH_SESSION_TTL_SECONDS', 24 * 60 * 60),
  // Bot Play buttons stay on the user's Telegram keyboard for a long time.
  // Their signed link must stay valid longer than the normal session.
  playLinkTtlSeconds: num('PLAY_LINK_TTL_SECONDS', 180 * 24 * 60 * 60),
  devAuthBypass: !isProduction && process.env.ALLOW_DEV_AUTH === 'true'
};

export function validateConfig() {
  const warnings: string[] = [];

  if (!config.telegramBotToken) {
    warnings.push('TELEGRAM_BOT_TOKEN is missing: the Telegram bot will not start.');
  }
  if (!config.chapaSecretKey && !config.chapaTestSecretKey) {
    warnings.push('No Chapa key is set: Chapa deposits will be unavailable.');
  }
  if (!process.env.SUPER_ADMIN_PASSWORD) {
    warnings.push('SUPER_ADMIN_PASSWORD is not set: the default super admin password is in use.');
  }
  if (config.allowMockDeposits) {
    warnings.push('ALLOW_MOCK_DEPOSITS is enabled: deposits are credited instantly. Never use this in production.');
  }
  if (!config.adminPassword) {
    warnings.push('ADMIN_PASSWORD is missing: the admin API is locked.');
  }
  if (!config.backendUrl) {
    warnings.push('BACKEND_URL is not set: Chapa callbacks/return URLs may be invalid.');
  }
  if (!config.miniAppUrl && !config.frontendUrl) {
    warnings.push('MINI_APP_URL/FRONTEND_URL are not set: the bot cannot open the Mini App.');
  }
  if (
    config.isProduction &&
    config.allowedOrigins.length === 0 &&
    !config.frontendUrl &&
    !config.miniAppUrl &&
    !config.backendUrl
  ) {
    warnings.push(
      'No ALLOWED_ORIGINS/FRONTEND_URL/MINI_APP_URL/BACKEND_URL is set: cross-origin browser requests will be rejected.'
    );
  }

  for (const warning of warnings) console.warn(`[config] ${warning}`);
}

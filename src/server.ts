import express from 'express';
import http from 'http';
import https from 'https';
import path from 'path';
import fs from 'fs';
import { Server as SocketIOServer } from 'socket.io';
import { Telegraf } from 'telegraf';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import { prisma } from './db';
import { setupBot } from './bot';
import { config, validateConfig } from './config';
import { startEngine, sendSyncToSocket, stopEngine } from './game/engine';
import { ensureSchema } from './schemaSync';
import { verifySession } from './session';
import apiRouter from './routes/api';
import adminRouter from './routes/admin';
import superAdminRouter from './routes/superadmin';
import { startManualDepositSweeper } from './services/manualDeposit';

validateConfig();

const app = express();
const server = http.createServer(app);

app.set('trust proxy', 1);

// ALLOWED_ORIGINS is the explicit allowlist, but the Mini App origin is also
// derived from MINI_APP_URL/FRONTEND_URL/BACKEND_URL. Those are required for
// the bot and for payment callbacks anyway, so a deployment that forgot to set
// ALLOWED_ORIGINS still works instead of failing every browser request.
const allowedOrigins = new Set<string>();
const addOrigin = (value: string) => {
  if (!value) return;
  try {
    allowedOrigins.add(new URL(value).origin);
  } catch {
    allowedOrigins.add(value);
  }
};
config.allowedOrigins.forEach(addOrigin);
addOrigin(config.frontendUrl);
addOrigin(config.miniAppUrl);
addOrigin(config.backendUrl);

const devOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

const corsOptions: cors.CorsOptions = {
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    if (allowedOrigins.has(origin)) return callback(null, true);
    if (!config.isProduction && devOrigin.test(origin)) return callback(null, true);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: false,
  // Browsers repeat the preflight for every request when no max-age is set.
  // The frontend and the API are on different hosts, so caching the preflight
  // removes one full round trip from each later call.
  maxAge: 86400
};

export const io = new SocketIOServer(server, {
  cors: corsOptions,
  transports: ['websocket', 'polling'],
  pingInterval: 25000,
  pingTimeout: 20000
});

// Sockets are public for game updates, but a valid app-session token joins the
// connection to the user's private room so payouts can be delivered privately.
io.use((socket, next) => {
  const token = socket.handshake.auth?.sessionToken;
  const telegramId = typeof token === 'string' ? verifySession(token) : null;
  if (telegramId) {
    socket.data.telegramId = telegramId;
    socket.join(`user:${telegramId}`);
  }
  next();
});

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    // Telegram Web embeds the Mini App in an iframe; X-Frame-Options would
    // block it. CSP frame-ancestors below is the equivalent allowlist.
    frameguard: false,
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", 'https://telegram.org'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        mediaSrc: ["'self'", 'blob:', 'https:'],
        connectSrc: ["'self'", 'https:', 'wss:'],
        frameAncestors: ["'self'", 'https://web.telegram.org', 'https://*.telegram.org'],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"]
      }
    }
  })
);
app.use(compression());
app.use(cors(corsOptions));
app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buffer) => {
      if ((req as any).originalUrl?.includes('/api/wallet/webhook')) {
        (req as any).rawBody = Buffer.from(buffer);
      }
    }
  })
);

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down.' }
});

const moneyLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many actions. Please wait a moment and try again.' }
});

app.use('/api', apiLimiter);
app.use(
  [
    '/api/game/buy-card',
    '/api/game/bingo',
    '/api/wallet/deposit',
    '/api/wallet/withdraw'
  ],
  moneyLimiter
);
app.use('/api', apiRouter);
app.use('/api/superadmin', superAdminRouter);
app.use('/api/admin', adminRouter);

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, uptime: process.uptime(), timestamp: Date.now() });
});

// Serve the built Mini App from the API server when a frontend build is
// present. This makes single-URL deployments work (the Mini App and the API
// share an origin), which removes CORS and baked-in API-URL mismatches. If
// there is no build (backend-only deployment), keep the plain health message.
const frontendDist = path.resolve(__dirname, '..', 'frontend', 'dist');
const frontendIndex = path.join(frontendDist, 'index.html');
const hasFrontendBuild = fs.existsSync(frontendIndex);

if (hasFrontendBuild) {
  console.log(`Serving Mini App from ${frontendDist}`);
  app.use(express.static(frontendDist, { index: false, maxAge: '1h' }));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
    // HTML must never be cached: it points at hashed asset names, and a cached
    // page paired with a fresh deploy is what produced the admin-*.css 404.
    res.set('Cache-Control', 'no-store, must-revalidate');
    const file =
      req.path === '/admin'
        ? path.join(frontendDist, 'admin.html')
        : req.path === '/super-admin' || req.path === '/superadmin'
          ? path.join(frontendDist, 'super-admin.html')
          : frontendIndex;
    res.sendFile(file, (error) => {
      if (error) next(error);
    });
  });
} else {
  app.get('/', (_req, res) => {
    res.send('Relax Bingo API is running');
  });
}

// Error handler must be registered last.
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled Error:', err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Internal Server Error' });
});

// Socket.io connection handling.
const broadcastLivePlayers = () => {
  io.emit('live_players_updated', { count: io.engine.clientsCount || 0 });
};

io.on('connection', (socket) => {
  socket.emit('server_time', { serverTime: Date.now() });
  sendSyncToSocket(socket);
  broadcastLivePlayers();

  socket.on('disconnect', () => {
    broadcastLivePlayers();
  });
});

// A light heartbeat keeps the "live now" pill honest even when nobody buys.
setInterval(broadcastLivePlayers, 15000).unref();

// Telegram bot setup.
export let bot: Telegraf | null = null;

if (!config.telegramBotToken) {
  console.warn('TELEGRAM_BOT_TOKEN is missing: Telegram bot disabled, API and Socket.io still run.');
} else {
  bot = new Telegraf(config.telegramBotToken);
  setupBot(bot);

  const launchBot = () => {
    bot!
      .launch()
      .then(() => console.log('Telegram Bot is running'))
      .catch((error) => {
        console.error('Failed to launch bot (retrying in 5s):', error);
        setTimeout(launchBot, 5000);
      });
  };
  launchBot();
}

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received: shutting down gracefully...`);

  stopEngine();
  if (bot) {
    try {
      bot.stop(signal);
    } catch {
      // Already stopped.
    }
  }

  server.close(() => console.log('HTTP server closed.'));
  io.close();

  await prisma.$disconnect().catch(() => undefined);
  console.log('Database disconnected.');
  process.exit(0);
};

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

server.listen(config.port, async () => {
  console.log(`Server is running on port ${config.port}`);

  // The deployed database can be older than prisma/schema.prisma. Add the
  // missing columns before the engine or a request tries to use them.
  try {
    await ensureSchema();
  } catch (error) {
    console.error('[schema] could not update database columns:', error);
  }

  // Tests and data tools can run the API without the draw loop so they do not
  // touch a live round.
  if (process.env.DISABLE_ENGINE === 'true') {
    console.log('[engine] DISABLE_ENGINE=true: draw loop not started.');
  } else {
    startEngine();
    // Re-check manual deposits that timed out. This is what turns an old
    // "pending" row into a credit or a clear rejection.
    startManualDepositSweeper();
  }

  // Render's Free plan spins a web service down after 15 minutes without
  // inbound traffic. UptimeRobot sends those requests from outside; this
  // self-check keeps the process awake after its first request even if the
  // external monitor is paused, misconfigured, or over its plan limit.
  const selfUrl = (process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
  if (/^https:\/\//.test(selfUrl)) {
    const check = () => {
      const request = https.get(`${selfUrl}/healthz`, { timeout: 15000 }, (response) => response.resume());
      request.on('timeout', () => request.destroy());
      request.on('error', (error) => console.warn('[keep-alive] self-check failed:', error.message));
    };
    setInterval(check, 10 * 60 * 1000).unref();
    console.log(`Self keep-alive enabled for ${selfUrl} (every 10 min)`);
  }
});

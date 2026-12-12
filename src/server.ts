import express from 'express';
import http from 'http';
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
import { verifySession } from './session';
import apiRouter from './routes/api';
import adminRouter from './routes/admin';

validateConfig();

const app = express();
const server = http.createServer(app);

app.set('trust proxy', 1);

const allowedOrigins = [...config.allowedOrigins];
const devOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

const corsOptions: cors.CorsOptions = {
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    if (!config.isProduction && devOrigin.test(origin)) return callback(null, true);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: false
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

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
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
    '/api/game/preview-card',
    '/api/game/bingo',
    '/api/wallet/deposit',
    '/api/wallet/withdraw'
  ],
  moneyLimiter
);
app.use('/api', apiRouter);
app.use('/api/admin', adminRouter);

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, uptime: process.uptime(), timestamp: Date.now() });
});

app.get('/', (_req, res) => {
  res.send('Relax Bingo API is running');
});

// Error handler must be registered last.
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled Error:', err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Internal Server Error' });
});

// Socket.io connection handling.
io.on('connection', (socket) => {
  socket.emit('server_time', { serverTime: Date.now() });
  sendSyncToSocket(socket);

  socket.on('disconnect', () => {
    // No per-socket state to clean up yet.
  });
});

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

server.listen(config.port, () => {
  console.log(`Server is running on port ${config.port}`);
  startEngine();
});

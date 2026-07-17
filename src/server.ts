import express from 'express';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { Telegraf } from 'telegraf';
import cors from 'cors';
import dotenv from 'dotenv';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { prisma } from './db';

dotenv.config({ override: true });

const app = express();
const server = http.createServer(app);

const allowedOrigins = process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : ['http://localhost:5173', 'http://localhost:3000', '*'];

const corsOptions = {
  origin: function (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) {
    if (!origin || allowedOrigins.includes(origin) || allowedOrigins.includes('*')) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  }
};

export const io = new SocketIOServer(server, {
  cors: corsOptions
});

import { startEngine, sendSyncToSocket } from './game/engine';

app.use(helmet());
app.use(cors(corsOptions));
app.use(express.json());

// API Rate Limiting
const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 120, // 120 requests per minute per IP
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api', apiLimiter);

import apiRouter from './routes/api';
import adminRouter from './routes/admin';
app.use('/api', apiRouter);
app.use('/api/admin', adminRouter);

// Global Error Handler
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error('Unhandled Error:', err);
  res.status(500).json({ error: 'Internal Server Error' });
});

// Socket.io connection handling
io.on('connection', (socket) => {
  console.log('A user connected:', socket.id);
  sendSyncToSocket(socket);

  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
  });
});

// Telegram Bot Setup
const botToken = process.env.TELEGRAM_BOT_TOKEN;
export let bot: Telegraf | null = null;
if (!botToken || botToken === 'YOUR_TELEGRAM_BOT_TOKEN_HERE') {
  console.warn('TELEGRAM_BOT_TOKEN is missing or invalid in .env. Telegram Bot will not start (API and Socket.io are still running).');
} else {
  bot = new Telegraf(botToken);
  
  bot.start((ctx) => {
    // You'd ideally put your Mini App URL here
    const webAppUrl = process.env.MINI_APP_URL || 'https://example.com';
    ctx.reply('Welcome to Relax Bingo! Click the button below to start playing.', {
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Play Relax Bingo', web_app: { url: webAppUrl } }]
        ]
      }
    });
  });

  const launchBot = () => {
    bot!.launch().then(() => {
      console.log('Telegram Bot is running');
    }).catch((err) => {
      console.error('Failed to launch bot (likely 409 conflict during deploy):', err);
      console.log('Retrying bot launch in 5 seconds...');
      setTimeout(launchBot, 5000);
    });
  };
  launchBot();
}

// Graceful Shutdown
const shutdown = async (signal: string) => {
  console.log(`\n${signal} signal received: shutting down gracefully...`);
  if (bot) {
    try {
      bot.stop(signal);
      console.log('Telegram bot stopped.');
    } catch (e) { }
  }
  
  server.close(() => {
    console.log('HTTP server closed.');
  });

  import('./game/engine').then(({ stopEngine }) => stopEngine());

  if (bot) bot.stop(signal);
  
  await prisma.$disconnect();
  console.log('Database disconnected.');
  
  process.exit(0);
};

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

// Basic API route
app.get('/', (req, res) => {
  res.send('Relax Bingo API is running');
});

const PORT = process.env.PORT || 3000;
// Trigger restart for Chapa config
server.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  startEngine();
});

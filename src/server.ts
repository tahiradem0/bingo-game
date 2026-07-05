import express from 'express';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { Telegraf } from 'telegraf';
import cors from 'cors';
import dotenv from 'dotenv';
import { prisma } from './db';

dotenv.config({ override: true });

const app = express();
const server = http.createServer(app);
export const io = new SocketIOServer(server, {
  cors: {
    origin: '*',
  }
});

import { startEngine } from './game/engine';

app.use(cors());
app.use(express.json());

import apiRouter from './routes/api';
import adminRouter from './routes/admin';
app.use('/api', apiRouter);
app.use('/api/admin', adminRouter);

// Socket.io connection handling
io.on('connection', (socket) => {
  console.log('A user connected:', socket.id);

  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
  });
});

// Telegram Bot Setup
const botToken = process.env.TELEGRAM_BOT_TOKEN;
if (!botToken || botToken === 'YOUR_TELEGRAM_BOT_TOKEN_HERE') {
  console.warn('TELEGRAM_BOT_TOKEN is missing or invalid in .env. Telegram Bot will not start (API and Socket.io are still running).');
} else {
  const bot = new Telegraf(botToken);
  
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

  bot.launch().then(() => {
    console.log('Telegram Bot is running');
  }).catch((err) => {
    console.error('Failed to launch bot:', err);
  });

  // Enable graceful stop
  process.once('SIGINT', () => bot.stop('SIGINT'));
  process.once('SIGTERM', () => bot.stop('SIGTERM'));
}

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

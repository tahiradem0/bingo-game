import express from 'express';
import cors from 'cors';
import { Telegraf } from 'telegraf';
import { PrismaClient } from '@prisma/client';
import { createServer } from 'http';
import { Server } from 'socket.io';
import dotenv from 'dotenv';
import { setupBot } from './bot';
import userRoutes from './routes/user';
import paymentRoutes from './routes/payment';
import gameRoutes from './routes/game';

dotenv.config();

const app = express();
const httpServer = createServer(app);
export const io = new Server(httpServer, {
  cors: {
    origin: '*',
  }
});

export const prisma = new PrismaClient();

app.use(cors());
app.use(express.json());

// API Routes
app.use('/api/user', userRoutes);
app.use('/api/payment', paymentRoutes);
app.use('/api/game', gameRoutes);

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!BOT_TOKEN || BOT_TOKEN === 'YOUR_TELEGRAM_BOT_TOKEN_HERE') {
  console.warn('WARNING: TELEGRAM_BOT_TOKEN is not set in .env');
}

export const bot = new Telegraf(BOT_TOKEN || 'DUMMY_TOKEN');

// Setup bot commands
setupBot(bot);

// Basic health check
app.get('/', (req, res) => {
  res.send('Joy Bingo Backend is running');
});

// Start the server
const PORT = process.env.PORT || 3000;
httpServer.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  if (BOT_TOKEN && BOT_TOKEN !== 'YOUR_TELEGRAM_BOT_TOKEN_HERE') {
    bot.launch();
    console.log('Telegram bot started');
  } else {
    console.log('Bot skipped launch due to missing token.');
  }
});

// Enable graceful stop
process.once('SIGINT', () => {
  if (BOT_TOKEN && BOT_TOKEN !== 'YOUR_TELEGRAM_BOT_TOKEN_HERE') bot.stop('SIGINT');
  prisma.$disconnect();
});
process.once('SIGTERM', () => {
  if (BOT_TOKEN && BOT_TOKEN !== 'YOUR_TELEGRAM_BOT_TOKEN_HERE') bot.stop('SIGTERM');
  prisma.$disconnect();
});

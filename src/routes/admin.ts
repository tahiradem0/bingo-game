import { Router } from 'express';
import { prisma } from '../db';
import { io, bot } from '../server';
import multer from 'multer';

const router = Router();
const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB limit
});

// Middleware to check admin role
router.use(async (req: any, res, next) => {
  const adminSecret = req.headers['x-admin-secret'] as string;
  const configuredPassword = process.env.ADMIN_PASSWORD;

  if (!configuredPassword) {
    return res.status(500).json({ error: 'ADMIN_PASSWORD environment variable is not configured on the server.' });
  }

  if (!adminSecret || adminSecret !== configuredPassword) {
    return res.status(401).json({ error: 'Unauthorized: Invalid Admin Password' });
  }

  // Find an admin user to act as the "target" for quiet bot messages like file uploads
  let adminUser = await prisma.user.findFirst({ where: { role: 'ADMIN' } });
  if (!adminUser) adminUser = await prisma.user.findFirst();
  
  if (adminUser) {
    req.user = adminUser;
  }
  
  next();
});

router.get('/stats', async (req, res) => {
  try {
    const totalUsers = await prisma.user.count();
    const totalGames = await prisma.game.count();
    
    // Sum of all successful deposits
    const deposits = await prisma.transaction.aggregate({
      where: { type: 'DEPOSIT', status: 'COMPLETED' },
      _sum: { amount: true }
    });

    const settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });

    res.json({
      totalUsers,
      totalGames,
      totalRevenue: deposits._sum.amount || 0,
      settings: settings || {}
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

router.get('/history', async (req, res) => {
  try {
    const games = await prisma.game.findMany({
      where: { status: 'COMPLETED' as any },
      orderBy: { createdAt: 'desc' },
      take: 50
    });

    const history = await Promise.all(games.map(async (game) => {
      const winnerIds = game.winnerIds || [];
      const drawnNumbers = game.drawnNumbers || [];
      
      const winners = await prisma.user.findMany({
        where: { id: { in: winnerIds } },
        select: { username: true, firstName: true, telegramId: true }
      });

      return {
        id: game.id,
        endTime: game.endTime,
        prizePool: game.prizePool,
        drawnCount: drawnNumbers.length,
        winningNumber: drawnNumbers.length > 0 ? drawnNumbers[drawnNumbers.length - 1] : null,
        winners: winners
      };
    }));

    res.json(history);
  } catch (error) {
    console.error('History fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch history' });
  }
});

router.post('/settings', upload.single('file'), async (req: any, res) => {
  try {
    const { gameIntervalSec, drawIntervalSec, maxCardsPerGame, autoAdvertMessage, autoAdvertImageUrl, autoAdvertVideoUrl, autoAdvertTime } = req.body;
    const updateData: any = {};
    if (gameIntervalSec !== undefined) updateData.gameIntervalSec = parseInt(gameIntervalSec);
    if (drawIntervalSec !== undefined) updateData.drawIntervalSec = parseInt(drawIntervalSec);
    if (maxCardsPerGame !== undefined) updateData.maxCardsPerGame = parseInt(maxCardsPerGame);
    if (autoAdvertMessage !== undefined) updateData.autoAdvertMessage = autoAdvertMessage;
    if (autoAdvertImageUrl !== undefined) updateData.autoAdvertImageUrl = autoAdvertImageUrl;
    if (autoAdvertVideoUrl !== undefined) updateData.autoAdvertVideoUrl = autoAdvertVideoUrl;
    if (autoAdvertTime !== undefined) updateData.autoAdvertTime = autoAdvertTime;

    if (req.file && bot) {
      // Upload to telegram to get file_id
      const telegramId = (req as any).user.telegramId;
      if (req.file.mimetype.startsWith('video/')) {
        const msg = await bot!.telegram.sendVideo(telegramId, { source: req.file.buffer });
        updateData.autoAdvertVideoUrl = (msg as any).video.file_id;
        updateData.autoAdvertImageUrl = null;
      } else {
        const msg = await bot!.telegram.sendPhoto(telegramId, { source: req.file.buffer });
        updateData.autoAdvertImageUrl = (msg as any).photo[(msg as any).photo.length - 1].file_id;
        updateData.autoAdvertVideoUrl = null;
      }
    }

    const settings = await prisma.settings.upsert({
      where: { id: 'singleton' },
      update: updateData,
      create: { 
        gameIntervalSec: updateData.gameIntervalSec || 120,
        drawIntervalSec: updateData.drawIntervalSec || 2,
        maxCardsPerGame: updateData.maxCardsPerGame || 2,
        ...updateData
      }
    });
    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

router.post('/force-start', async (req, res) => {
  try {
    const waitingGame = await prisma.game.findFirst({ where: { status: 'WAITING' } });
    if (!waitingGame) return res.status(400).json({ error: 'No waiting game to start' });

    // Set start time to 2 seconds from now
    const targetStart = new Date(Date.now() + 2000);
    await prisma.game.update({
      where: { id: waitingGame.id },
      data: { startTime: targetStart }
    });
    
    res.json({ success: true, message: 'Game start forced in 2 seconds.' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to force start game' });
  }
});

router.post('/broadcast', upload.single('file'), async (req: any, res) => {
  try {
    if (!bot) return res.status(503).json({ error: 'Telegram Bot is not running on this server instance.' });
    
    const { message, imageUrl, videoUrl } = req.body;
    if (!message && !imageUrl && !videoUrl && !req.file) return res.status(400).json({ error: 'Message, Image, or Video is required.' });

    const users = await prisma.user.findMany({ select: { telegramId: true } });
    if (users.length === 0) return res.status(400).json({ error: 'No registered users to broadcast to.' });

    res.json({ success: true, message: `Broadcast started to ${users.length} users. This will process in the background.` });

    // Process in background to avoid blocking response and to handle Telegram rate limits
    (async () => {
      let successCount = 0;
      let failCount = 0;
      let cachedFileId: string | null = null;

      for (const user of users) {
        try {
          if (req.file) {
            if (req.file.mimetype.startsWith('video/')) {
              if (cachedFileId) {
                await bot!.telegram.sendVideo(user.telegramId, cachedFileId, { caption: message });
              } else {
                const msg = await bot!.telegram.sendVideo(user.telegramId, { source: req.file.buffer }, { caption: message });
                cachedFileId = (msg as any).video.file_id;
              }
            } else {
              if (cachedFileId) {
                await bot!.telegram.sendPhoto(user.telegramId, cachedFileId, { caption: message });
              } else {
                const msg = await bot!.telegram.sendPhoto(user.telegramId, { source: req.file.buffer }, { caption: message });
                cachedFileId = (msg as any).photo[(msg as any).photo.length - 1].file_id;
              }
            }
          } else if (videoUrl) {
            await bot.telegram.sendVideo(user.telegramId, videoUrl, { caption: message });
          } else if (imageUrl) {
            await bot.telegram.sendPhoto(user.telegramId, imageUrl, { caption: message });
          } else if (message) {
            await bot.telegram.sendMessage(user.telegramId, message);
          }
          successCount++;
          // Wait 50ms to avoid Telegram rate limits (~20 msgs per second)
          await new Promise(r => setTimeout(r, 50));
        } catch (e) {
          failCount++;
        }
      }
      console.log(`[Broadcast Finished] Success: ${successCount}, Failed: ${failCount}`);
    })();

  } catch (error) {
    res.status(500).json({ error: 'Failed to broadcast message' });
  }
});

router.get('/ping', (req, res) => {
  res.json({ success: true, message: 'Server is awake and running!' });
});

export default router;

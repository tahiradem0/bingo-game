import { Router } from 'express';
import { prisma } from '../db';

const router = Router();

// Placeholder middleware to validate Telegram initData
// For local testing, we assume frontend sends telegramId in headers
router.use((req: any, res, next) => {
  const telegramId = req.headers['x-telegram-id'] as string;
  if (!telegramId) {
    return res.status(401).json({ error: 'Unauthorized: missing x-telegram-id header' });
  }
  req.user = { telegramId };
  next();
});

// GET /api/user/wallet
router.get('/wallet', async (req: any, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { telegramId: req.user.telegramId },
      select: {
        welcomeBonus: true,
        depositBalance: true,
        winningBalance: true,
        gamesPlayed: true,
      },
    });
    
    if (!user) return res.status(404).json({ error: 'User not found' });
    
    const totalBalance = user.welcomeBonus + user.depositBalance + user.winningBalance;
    
    res.json({
      ...user,
      totalBalance
    });
  } catch (error) {
    console.error('Error fetching wallet:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;

import { Router } from 'express';
import { prisma } from '../db';
import { io } from '../server';
import { generateUniqueCards, checkBingo, BingoCard } from '../game/generator';

const router = Router();

// Middleware for auth
router.use((req: any, res, next) => {
  const telegramId = req.headers['x-telegram-id'] as string;
  if (!telegramId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  req.user = { telegramId };
  next();
});

// Get current game status
router.get('/current', async (req: any, res) => {
  try {
    let game = await prisma.game.findFirst({
      where: { status: { in: ['WAITING', 'ACTIVE'] } },
      orderBy: { createdAt: 'desc' },
      include: {
        cards: {
          where: { user: { telegramId: req.user.telegramId } }
        }
      }
    });

    if (!game) {
      return res.json({ status: 'NONE', message: 'No active game. Please wait for the next round.' });
    }

    res.json(game);
  } catch (error) {
    res.status(500).json({ error: 'Server error' });
  }
});

// Buy a card
router.post('/buy-card', async (req: any, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { telegramId: req.user.telegramId } });
    if (!user) return res.status(404).json({ error: 'User not found' });

    let settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
    const cardPrice = settings?.cardPrice || 10;

    const game = await prisma.game.findFirst({
      where: { status: 'WAITING' },
    });

    if (!game) return res.status(400).json({ error: 'Game is already active or finished. Cannot buy cards now.' });

    // Check balance (Bonus is used first for playing)
    const totalBalance = user.welcomeBonus + user.depositBalance + user.winningBalance;
    if (totalBalance < cardPrice) return res.status(400).json({ error: 'Insufficient balance.' });

    // Check if they already bought a card
    const existingCard = await prisma.card.findUnique({
      where: { gameId_userId: { gameId: game.id, userId: user.id } }
    });
    if (existingCard) return res.status(400).json({ error: 'You already have a card for this game.' });

    // Deduct balance (priority: bonus, then deposit, then winning)
    let newBonus = user.welcomeBonus;
    let newDeposit = user.depositBalance;
    let newWinning = user.winningBalance;

    let remaining = cardPrice;
    if (newBonus >= remaining) {
      newBonus -= remaining;
      remaining = 0;
    } else {
      remaining -= newBonus;
      newBonus = 0;
    }

    if (remaining > 0) {
      if (newDeposit >= remaining) {
        newDeposit -= remaining;
        remaining = 0;
      } else {
        remaining -= newDeposit;
        newDeposit = 0;
      }
    }

    if (remaining > 0) {
      newWinning -= remaining;
    }

    // Generate unique card 
    const newCardData = generateUniqueCards(1)[0];
    const cardCount = await prisma.card.count({ where: { gameId: game.id } });

    const newCard = await prisma.card.create({
      data: {
        gameId: game.id,
        userId: user.id,
        cardNumber: cardCount + 1,
        gridData: newCardData as any,
      }
    });

    // Update User and Game prize pool
    await prisma.user.update({
      where: { id: user.id },
      data: {
        welcomeBonus: newBonus,
        depositBalance: newDeposit,
        winningBalance: newWinning,
        gamesPlayed: { increment: 1 }
      }
    });

    await prisma.game.update({
      where: { id: game.id },
      data: {
        prizePool: { increment: cardPrice }
      }
    });

    io.emit('prize_pool_updated', { gameId: game.id, prizePool: game.prizePool + cardPrice });

    res.json(newCard);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to buy card' });
  }
});

// Call BINGO
router.post('/bingo', async (req: any, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { telegramId: req.user.telegramId } });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const game = await prisma.game.findFirst({
      where: { status: 'ACTIVE' }
    });
    if (!game) return res.status(400).json({ error: 'No active game' });

    const card = await prisma.card.findUnique({
      where: { gameId_userId: { gameId: game.id, userId: user.id } }
    });
    if (!card) return res.status(400).json({ error: 'You do not have a card in this game' });

    const isBingo = checkBingo(card.gridData as any as BingoCard, game.drawnNumbers);

    if (!isBingo) {
      return res.status(400).json({ error: 'Invalid Bingo!' });
    }

    // Validate if already won
    if (game.winnerIds.includes(user.id)) {
      return res.status(400).json({ error: 'You already called Bingo.' });
    }

    // Mark as winner (Simplified: first to call wins the whole pool minus fee)
    const updatedGame = await prisma.game.update({
      where: { id: game.id },
      data: {
        winnerIds: { push: user.id },
        status: 'FINISHED',
        endTime: new Date()
      }
    });

    await prisma.card.update({
      where: { id: card.id },
      data: { isWinner: true }
    });

    let settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
    const platformFeePct = settings?.platformFeePct || 10;
    
    const totalPrize = game.prizePool;
    const platformFee = totalPrize * (platformFeePct / 100);
    const winAmount = totalPrize - platformFee;

    await prisma.user.update({
      where: { id: user.id },
      data: { winningBalance: { increment: winAmount } }
    });

    await prisma.transaction.create({
      data: {
        userId: user.id,
        amount: winAmount,
        type: 'WINNING',
        status: 'COMPLETED',
        reference: `WIN-${game.id}-${user.id}`
      }
    });

    io.emit('game_ended', { 
      gameId: game.id, 
      winners: [user.firstName || user.username || 'Player'], 
      prize: winAmount 
    });

    // Start a new waiting game automatically
    import('../game/engine').then(m => m.createNewGame());

    res.json({ message: 'BINGO! You won.', prize: winAmount });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error validating BINGO' });
  }
});

export default router;

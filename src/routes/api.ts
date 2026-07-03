import express from 'express';
import { prisma } from '../db';
import { generateCardGrid, checkBingo } from '../gameEngine';
import { io } from '../server';
import { getSettings } from '../game/engine';
import axios from 'axios';

const router = express.Router();
const CHAPA_SECRET_KEY = process.env.CHAPA_SECRET_KEY || 'CHASECK_TEST-xxxx';

// Get User Wallet (Uses x-telegram-id header)
router.get('/user/wallet', async (req, res) => {
  try {
    const telegramId = req.headers['x-telegram-id'] as string;
    if (!telegramId) return res.status(400).json({ error: 'Missing telegram id' });
    const user = await prisma.user.findUnique({ where: { telegramId } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(user);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get User Profile
router.get('/user/:telegramId', async (req, res) => {
  try {
    const { telegramId } = req.params;
    const user = await prisma.user.findUnique({
      where: { telegramId }
    });
    
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    res.json(user);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Create/Update User (On Bot Start or WebApp Init)
router.post('/user/sync', async (req, res) => {
  try {
    const { telegramId, username, firstName, lastName } = req.body;
    if (!telegramId) return res.status(400).json({ error: 'telegramId is required' });

    let user = await prisma.user.findUnique({ where: { telegramId } });
    if (!user) {
      user = await prisma.user.create({
        data: {
          telegramId,
          username,
          firstName,
          lastName,
          // Welcome bonus defaults to 10.0 in schema
        }
      });
    }
    res.json(user);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get Current Game
router.get('/game/current', async (req, res) => {
  try {
    const telegramId = req.headers['x-telegram-id'] as string;
    
    const [game, user] = await Promise.all([
      prisma.game.findFirst({
        where: { status: { in: ['WAITING', 'ACTIVE'] } },
        orderBy: { createdAt: 'desc' }
      }),
      telegramId ? prisma.user.findUnique({ where: { telegramId } }) : Promise.resolve(null)
    ]);

    if (!game) return res.json({ status: 'NONE', message: 'No active game. Please wait for the server to start a new round.' });
    
    // Fetch the user's cards for this game
    let userCards: any[] = [];
    if (user) {
        userCards = await prisma.card.findMany({
          where: { gameId: game.id, userId: user.id }
        });
    }
    
    res.json({ ...game, cards: userCards });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get Taken Cards for Current Game (Issue #7: Parallelized)
router.get('/game/current/cards', async (req, res) => {
  try {
    const game = await prisma.game.findFirst({
      where: { status: 'WAITING' },
      orderBy: { createdAt: 'desc' },
      select: { id: true }
    });
    if (!game) return res.json([]);
    const cards = await prisma.card.findMany({
      where: { gameId: game.id },
      select: { cardNumber: true }
    });
    res.json(cards.map(c => c.cardNumber));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Buy a Bingo Card
router.post('/game/buy-card', async (req, res) => {
  try {
    const telegramId = req.headers['x-telegram-id'] as string;
    const { cardNumber } = req.body;

    if (!telegramId) return res.status(400).json({ error: 'Missing telegram id' });
    if (!cardNumber || cardNumber < 1 || cardNumber > 400) {
      return res.status(400).json({ error: 'Invalid card number. Please choose between 1 and 400.' });
    }
    
    const [user, game] = await Promise.all([
      prisma.user.findUnique({ where: { telegramId } }),
      prisma.game.findFirst({
        where: { status: 'WAITING' },
        orderBy: { createdAt: 'desc' }
      })
    ]);
    
    if (!user) return res.status(404).json({ error: 'User not found' });
    const userId = user.id;
    
    if (!game) {
      return res.status(400).json({ error: 'No game is available for buying cards' });
    }
    
    if (game.startTime && game.startTime.getTime() - Date.now() < 1000) {
      return res.status(400).json({ error: 'Game is starting, too late to buy!' });
    }

    const gameId = game.id;

    // Use dynamic settings (Issue #14)
    const settings = await getSettings();
    const CARD_PRICE = settings?.cardPrice || 10;
    const totalBalance = user.welcomeBonus + user.depositBalance + user.winningBalance;
    if (totalBalance < CARD_PRICE) {
      return res.status(400).json({ error: 'Insufficient balance' });
    }

    // Attempt to deduct. Priority: Bonus -> Deposit -> Winning
    let remain = CARD_PRICE;
    let newBonus = user.welcomeBonus;
    let newDeposit = user.depositBalance;
    let newWinning = user.winningBalance;

    if (newBonus >= remain) {
      newBonus -= remain; remain = 0;
    } else {
      remain -= newBonus; newBonus = 0;
    }

    if (remain > 0) {
      if (newDeposit >= remain) {
        newDeposit -= remain; remain = 0;
      } else {
        remain -= newDeposit; newDeposit = 0;
      }
    }

    if (remain > 0) {
      newWinning -= remain; remain = 0;
    }

    // Issue #8: Removed redundant userHasCard query — @@unique constraint + P2002 handler catches this

    // Deduct and create card in a transaction
    const [updatedUser, card] = await prisma.$transaction([
      prisma.user.update({
        where: { id: userId },
        data: {
          welcomeBonus: newBonus,
          depositBalance: newDeposit,
          winningBalance: newWinning,
          gamesPlayed: { increment: 1 }
        }
      }),
      prisma.card.create({
        data: {
          gameId,
          userId,
          cardNumber,
          gridData: generateCardGrid() as any
        }
      }),
      prisma.game.update({
        where: { id: gameId },
        data: {
          prizePool: { increment: CARD_PRICE } // Adds 10 ETB to prize pool
        }
      }),
      prisma.transaction.create({
        data: {
          userId,
          amount: CARD_PRICE,
          type: 'BUY_CARD',
          status: 'COMPLETED'
        }
      })
    ]);

    // Broadcast to others that this card is taken
    io.emit('card_purchased', { gameId, cardNumber });

    // Issue #5: Emit prize pool update so other users see it in real-time
    const updatedGame = await prisma.game.findUnique({ where: { id: gameId }, select: { prizePool: true } });
    if (updatedGame) {
      io.emit('prize_pool_updated', { gameId, prizePool: updatedGame.prizePool });
    }

    res.json(card);
  } catch (error: any) {
    console.error(error);
    if (error.code === 'P2002') {
      return res.status(400).json({ error: 'This card was just bought by someone else!' });
    }
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Call Bingo
router.post('/game/bingo', async (req, res) => {
  try {
    const telegramId = req.headers['x-telegram-id'] as string;
    if (!telegramId) return res.status(400).json({ error: 'Missing telegram id' });
    
    const [user, game] = await Promise.all([
      prisma.user.findUnique({ where: { telegramId } }),
      prisma.game.findFirst({
        where: { status: 'ACTIVE' },
        orderBy: { createdAt: 'desc' }
      })
    ]);

    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!game) return res.status(400).json({ error: 'No active game to call BINGO on' });

    const card = await prisma.card.findUnique({
      where: { gameId_userId: { gameId: game.id, userId: user.id } }
    });
    if (!card) return res.status(400).json({ error: 'You do not have a card for this game' });

    if ((card as any).isDisqualified) {
      return res.status(400).json({ error: 'You are disqualified from this round!' });
    }

    // 1. Verify the Bingo board
    const gridData = card.gridData as number[][];
    const isValid = checkBingo(gridData, game.drawnNumbers);
    
    if (!isValid) {
      // Disqualify the player
      await prisma.card.update({
        where: { id: card.id },
        data: { isDisqualified: true } as any
      });
      
      // If everyone is disqualified, end the game early
      const activePlayers = await prisma.card.count({
        where: { gameId: game.id, isDisqualified: false }
      });
      
      if (activePlayers === 0) {
        await prisma.game.update({
          where: { id: game.id },
          data: { status: 'FINISHED', endTime: new Date() }
        });
        io.emit('game_ended', { gameId: game.id, winners: [], message: 'All players disqualified.' });
      }

      return res.status(400).json({ error: 'FALSE BINGO! You are disqualified from this round and lose your entry fee!' });
    }

    // 2. Calculate Prize & Fees (Issue #9: use cached settings)
    const settings = await getSettings();
    const feePct = settings?.platformFeePct || 10;
    
    const platformFee = game.prizePool * (feePct / 100);
    const finalPrize = game.prizePool - platformFee;

    // 3. Atomically end game and payout winner (First come, first serve!)
    const [updatedGame, updatedUser] = await prisma.$transaction([
      prisma.game.update({
        where: { id: game.id, status: 'ACTIVE' }, // Ensures only the first person to call BINGO wins
        data: { 
          status: 'FINISHED', 
          endTime: new Date(),
          winnerIds: [user.id]
        }
      }),
      prisma.card.update({
        where: { id: card.id },
        data: { isWinner: true }
      }),
      prisma.user.update({
        where: { id: user.id },
        data: { winningBalance: { increment: finalPrize } }
      }),
      prisma.transaction.create({
        data: {
          userId: user.id,
          amount: finalPrize,
          type: 'WINNING',
          status: 'COMPLETED',
          reference: `WIN-${game.id.substring(0,8)}`
        }
      })
    ]);

    // 4. Broadcast the winner to all clients
    const winnerName = user.username || user.firstName || 'A Player';
    io.emit('game_ended', { 
      gameId: game.id, 
      winners: [winnerName], 
      prize: finalPrize,
      message: `BINGO! ${winnerName} won ${finalPrize.toFixed(2)} ETB!`
    });

    res.json({ success: true, prize: finalPrize, fee: platformFee, message: 'BINGO CALL RECEIVED!' });
  } catch (error: any) {
    // If the game was already FINISHED by someone else slightly earlier, Prisma will throw P2025 (RecordNotFound)
    if (error.code === 'P2025') {
      return res.status(400).json({ error: 'Too late! Someone else already called BINGO!' });
    }
    console.error(error);
    res.status(500).json({ error: 'Failed to call bingo' });
  }
});

// Deposit (Issue #12: Uses x-telegram-id header instead of userId in body)
router.post('/wallet/deposit', async (req, res) => {
  try {
    const telegramId = req.headers['x-telegram-id'] as string;
    const { userId: bodyUserId, amount, phoneNumber, returnUrl } = req.body;
    if (!amount || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });

    // Support both old (userId in body) and new (telegramId header) approaches
    let user;
    if (telegramId) {
      user = await prisma.user.findUnique({ where: { telegramId } });
    } else if (bodyUserId) {
      user = await prisma.user.findUnique({ where: { id: bodyUserId } });
    }
    if (!user) return res.status(404).json({ error: 'User not found' });
    const userId = user.id;

    const tx_ref = `TX-${Date.now()}-${userId.substring(0,8)}`;

    await prisma.transaction.create({
      data: {
        userId,
        amount,
        type: 'DEPOSIT',
        status: 'PENDING',
        reference: tx_ref
      }
    });

    // If Chapa isn't configured, fallback to instant mock deposit for testing
    if (CHAPA_SECRET_KEY.includes('TEST-xxxx')) {
      await prisma.$transaction([
        prisma.transaction.update({ where: { reference: tx_ref }, data: { status: 'COMPLETED' } }),
        prisma.user.update({ where: { id: userId }, data: { depositBalance: { increment: amount } } })
      ]);
      return res.json({ success: true, message: 'Mock Deposit Successful (Add CHAPA_SECRET_KEY to .env to use real payments)' });
    }

    const chapaRequest: any = {
       amount: amount.toString(),
       currency: 'ETB',
       email: user.username ? `${user.username}@t.me` : 'test@joybingo.com',
       first_name: user.firstName || 'Player',
       last_name: user.lastName || 'JoyBingo',
       tx_ref: tx_ref,
       callback_url: `${process.env.BACKEND_URL}/api/wallet/webhook`,
       return_url: returnUrl ? (returnUrl.includes('?') ? `${returnUrl}&tx_ref=${tx_ref}` : `${returnUrl}?tx_ref=${tx_ref}`) : `${process.env.MINI_APP_URL}`,
       customization: {
          title: "JoyBingo",
          description: `Deposit ${amount} ETB to Joy Bingo wallet`
       }
    };

    const chapaResponse = await axios.post('https://api.chapa.co/v1/transaction/initialize', chapaRequest, {
       headers: {
           Authorization: `Bearer ${CHAPA_SECRET_KEY}`,
           'Content-Type': 'application/json'
       }
    });

    if (chapaResponse.data && chapaResponse.data.status === 'success') {
       return res.json({ success: true, checkoutUrl: chapaResponse.data.data.checkout_url });
    } else {
       return res.status(400).json({ error: 'Failed to initialize Chapa payment' });
    }

  } catch (error: any) {
    console.error(error.response?.data || error);
    res.status(500).json({ error: error.response?.data?.message || error.message || 'Failed to deposit' });
  }
});

// Chapa Webhook (Issue #10: added try-catch)
router.post('/wallet/webhook', async (req, res) => {
  try {
    const hash = req.headers['chapa-signature'];
    if (hash !== process.env.CHAPA_WEBHOOK_SECRET) return res.status(401).send('Forbidden');

    const { event, data } = req.body;
    if (event === 'charge.success') {
      const tx = await prisma.transaction.findFirst({ where: { reference: data.tx_ref } });
      if (tx && tx.status === 'PENDING') {
        await prisma.$transaction([
          prisma.transaction.update({ where: { id: tx.id }, data: { status: 'COMPLETED' } }),
          prisma.user.update({ where: { id: tx.userId }, data: { depositBalance: { increment: tx.amount } } })
        ]);
      }
    }
    res.sendStatus(200);
  } catch (error) {
    console.error('Webhook error:', error);
    res.sendStatus(200); // Always return 200 to prevent Chapa from retrying
  }
});

// Chapa Verification (Fallback for Local Testing)
router.get('/wallet/verify/:tx_ref', async (req, res) => {
  try {
    const { tx_ref } = req.params;
    const tx = await prisma.transaction.findUnique({ where: { reference: tx_ref } });
    if (!tx) return res.status(404).json({ error: 'Transaction not found' });
    if (tx.status !== 'PENDING') return res.json({ success: true, message: 'Transaction already processed' });

    const verifyRes = await axios.get(`https://api.chapa.co/v1/transaction/verify/${tx_ref}`, {
      headers: { Authorization: `Bearer ${CHAPA_SECRET_KEY}` }
    });

    if (verifyRes.data?.data?.status === 'success') {
      await prisma.$transaction([
        prisma.transaction.update({ where: { id: tx.id }, data: { status: 'COMPLETED' } }),
        prisma.user.update({ where: { id: tx.userId }, data: { depositBalance: { increment: tx.amount } } })
      ]);
      return res.json({ success: true, message: 'Payment verified successfully!' });
    }
    res.status(400).json({ error: 'Payment not successful yet' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to verify transaction' });
  }
});

// Withdraw (Issues #11, #12, #14: uses telegramId header, DB transaction, dynamic settings)
router.post('/wallet/withdraw', async (req, res) => {
  try {
    const telegramId = req.headers['x-telegram-id'] as string;
    const { userId: bodyUserId, amount, phoneNumber } = req.body;

    // Support both old (userId in body) and new (telegramId header) approaches
    let user;
    if (telegramId) {
      user = await prisma.user.findUnique({ where: { telegramId } });
    } else if (bodyUserId) {
      user = await prisma.user.findUnique({ where: { id: bodyUserId } });
    }
    if (!user) return res.status(404).json({ error: 'User not found' });
    const userId = user.id;

    // Use dynamic settings (Issue #14)
    const settings = await getSettings();
    const WITHDRAWAL_FEE = settings?.withdrawalFee || 20.0;
    const MIN_WITHDRAWAL = settings?.minWithdrawal || 50.0;
    const MIN_GAMES = settings?.minGamesPlayed || 5;

    if (amount < MIN_WITHDRAWAL) {
      return res.status(400).json({ error: `Minimum withdrawal is ${MIN_WITHDRAWAL} ETB` });
    }
    if (user.gamesPlayed < MIN_GAMES) {
      return res.status(400).json({ error: `You must play at least ${MIN_GAMES} games` });
    }

    const availableWithdrawal = user.depositBalance + user.winningBalance;
    if (availableWithdrawal < amount) {
      return res.status(400).json({ error: 'Insufficient funds for withdrawal' });
    }

    // Deduct amount. Priority: winningBalance, then depositBalance.
    let remain = amount;
    let newWinning = user.winningBalance;
    let newDeposit = user.depositBalance;

    if (newWinning >= remain) {
      newWinning -= remain; remain = 0;
    } else {
      remain -= newWinning; newWinning = 0;
    }

    if (remain > 0) {
      newDeposit -= remain; remain = 0;
    }

    // The user receives: amount - WITHDRAWAL_FEE
    const finalAmount = amount - WITHDRAWAL_FEE;

    // Issue #11: Wrap everything in a single DB transaction
    await prisma.$transaction([
      prisma.user.update({
        where: { id: userId },
        data: {
          winningBalance: newWinning,
          depositBalance: newDeposit
        }
      }),
      prisma.transaction.create({
        data: {
          userId,
          amount,
          type: 'WITHDRAW',
          status: 'COMPLETED',
          reference: `WD-${Date.now()}`
        }
      }),
      prisma.transaction.create({
        data: {
          userId,
          amount: WITHDRAWAL_FEE,
          type: 'FEE',
          status: 'COMPLETED',
          reference: `FEE-${Date.now()}`
        }
      })
    ]);

    res.json({ success: true, finalAmount, message: 'Withdrawal processed successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to process withdrawal' });
  }
});

export default router;

import { Router } from 'express';
import { prisma } from '../db';
import axios from 'axios';

const router = Router();

// Middleware for auth
router.use((req: any, res, next) => {
  const telegramId = req.headers['x-telegram-id'] as string;
  if (!telegramId) {
    return res.status(401).json({ error: 'Unauthorized: missing x-telegram-id header' });
  }
  req.user = { telegramId };
  next();
});

const CHAPA_SECRET = process.env.CHAPA_SECRET_KEY;

// Initiate Deposit
router.post('/deposit', async (req: any, res) => {
  const { amount, phone, email, firstName, lastName } = req.body;
  if (!amount || amount < 10) return res.status(400).json({ error: 'Minimum deposit is 10 ETB' });

  try {
    const user = await prisma.user.findUnique({ where: { telegramId: req.user.telegramId } });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const txRef = `DEP-${Date.now()}-${user.id.substring(0,5)}`;

    await prisma.transaction.create({
      data: {
        userId: user.id,
        amount: parseFloat(amount),
        type: 'DEPOSIT',
        status: 'PENDING',
        reference: txRef,
      }
    });

    const backendUrl = process.env.BACKEND_PUBLIC_URL || 'http://localhost:3000';
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';

    const response = await axios.post(
      'https://api.chapa.co/v1/transaction/initialize',
      {
        amount: amount.toString(),
        currency: 'ETB',
        email: email || 'test@joybingo.local',
        first_name: firstName || user.firstName || 'Player',
        last_name: lastName || user.lastName || 'Joy',
        phone_number: phone,
        tx_ref: txRef,
        callback_url: `${backendUrl}/api/payment/chapa-callback`,
        return_url: `${frontendUrl}/wallet?status=success`,
        customization: {
          title: 'Joy Bingo Deposit',
          description: 'Wallet Top Up'
        }
      },
      {
        headers: {
          Authorization: `Bearer ${CHAPA_SECRET}`,
        }
      }
    );

    res.json(response.data);
  } catch (error: any) {
    console.error('Chapa init error:', error?.response?.data || error);
    res.status(500).json({ error: 'Failed to initiate payment' });
  }
});

// Withdrawal Request
router.post('/withdraw', async (req: any, res) => {
  const { amount, phone } = req.body;
  if (!amount || !phone) return res.status(400).json({ error: 'Amount and phone number are required' });

  try {
    const user = await prisma.user.findUnique({ where: { telegramId: req.user.telegramId } });
    if (!user) return res.status(404).json({ error: 'User not found' });

    let settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
    if (!settings) {
      settings = await prisma.settings.create({ data: {} }); // Create defaults if missing
    }
    const minWithdrawal = settings.minWithdrawal;
    const minGames = settings.minGamesPlayed;
    const fee = settings.withdrawalFee;

    const withdrawAmount = parseFloat(amount);

    if (user.winningBalance < withdrawAmount) {
      return res.status(400).json({ error: 'Insufficient winning balance' });
    }
    if (user.gamesPlayed < minGames) {
      return res.status(400).json({ error: `Must play at least ${minGames} games to withdraw` });
    }
    if (withdrawAmount < minWithdrawal) {
      return res.status(400).json({ error: `Minimum withdrawal is ${minWithdrawal} ETB` });
    }

    const finalAmount = withdrawAmount - fee;
    if (finalAmount <= 0) {
      return res.status(400).json({ error: 'Withdrawal amount must be greater than the fee' });
    }

    const txRef = `WIT-${Date.now()}-${user.id.substring(0,5)}`;

    const tx = await prisma.transaction.create({
      data: {
        userId: user.id,
        amount: withdrawAmount,
        type: 'WITHDRAW',
        status: 'PENDING',
        reference: txRef,
      }
    });

    // Deduct immediately, pending approval
    await prisma.user.update({
      where: { id: user.id },
      data: { winningBalance: { decrement: withdrawAmount } }
    });

    res.json({ message: 'Withdrawal requested successfully.', tx, finalAmount, fee });
  } catch (error) {
    console.error('Withdraw error:', error);
    res.status(500).json({ error: 'Failed to process withdrawal' });
  }
});

export default router;

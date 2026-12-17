// Withdrawal request logic shared by the Mini App API route and the Telegram bot.
// The balance check, fee and payout row are created in one serializable
// transaction with a row lock, so two requests cannot spend the same money.

import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../db';
import { config } from '../config';
import { getSettings } from '../game/engine';
import { bot } from '../server';
import { adminTelegramIdsOf } from './adminNotify';

export class WithdrawalError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function makeReference(prefix: string): string {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

async function runSerializable<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 10000,
        timeout: 20000
      });
    } catch (error: any) {
      if (error?.code === 'P2034' && attempt < 2) continue;
      throw error;
    }
  }
  throw new Error('Transaction retries exhausted');
}

export interface WithdrawalResult {
  payout: any;
  user: any;
  fee: number;
  finalAmount: number;
}

export async function requestWithdrawal(
  telegramId: string,
  input: { amount: unknown; phoneNumber: unknown; fullName?: unknown },
  options: { notifyUser?: boolean } = {}
): Promise<WithdrawalResult> {
  const rawAmount = Number(input.amount);
  const amount = Math.round(rawAmount * 100) / 100;
  const payoutPhoneRaw = typeof input.phoneNumber === 'string' ? input.phoneNumber.trim() : '';
  const payoutName = typeof input.fullName === 'string' ? input.fullName.trim() : null;

  const digits = payoutPhoneRaw.replace(/[^0-9]/g, '');
  if (digits.length < 9 || digits.length > 15) {
    throw new WithdrawalError('Please provide a valid Telebirr phone number.');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new WithdrawalError('Invalid withdrawal amount.');
  }

  const settings = await getSettings();
  const minWithdrawal = Math.max(0, Number(settings?.minWithdrawal ?? 50));
  const minGamesPlayed = Math.max(0, Number(settings?.minGamesPlayed ?? 5));
  const feeMode = settings?.withdrawalFeeMode === 'FLAT' ? 'FLAT' : 'PERCENT';

  let withdrawalFee: number;
  if (feeMode === 'FLAT') {
    withdrawalFee = Math.max(0, Number(settings?.withdrawalFee ?? 20));
  } else {
    const feePct = Math.max(0, Number(settings?.withdrawalFeePct ?? 2));
    const feeMin = Math.max(0, Number(settings?.withdrawalFeeMin ?? 0));
    const feeMax = Math.max(feeMin, Number(settings?.withdrawalFeeMax ?? 0));
    withdrawalFee = (amount * feePct) / 100;
    withdrawalFee = Math.max(feeMin, withdrawalFee);
    if (feeMax > 0) withdrawalFee = Math.min(feeMax, withdrawalFee);
  }
  withdrawalFee = Math.min(amount, Math.round(withdrawalFee * 100) / 100);

  if (amount < minWithdrawal) {
    throw new WithdrawalError(`Minimum withdrawal is ${minWithdrawal.toFixed(2)} ETB.`);
  }
  if (amount <= withdrawalFee) {
    throw new WithdrawalError(
      `Withdrawal amount must be greater than the ${withdrawalFee.toFixed(2)} ETB fee.`
    );
  }

  const result = await runSerializable(async (tx) => {
    const locked = await tx.$queryRaw<
      Array<{
        id: string;
        depositBalance: number;
        winningBalance: number;
        gamesPlayed: number;
        totalWagered: number;
        wagerRequired: number;
      }>
    >`
      SELECT "id", "depositBalance", "winningBalance", "gamesPlayed", "totalWagered", "wagerRequired"
      FROM "User"
      WHERE "telegramId" = ${telegramId}
      FOR UPDATE
    `;
    const user = locked[0];
    if (!user) throw new WithdrawalError('User not found.', 404);

    if (user.gamesPlayed < minGamesPlayed) {
      throw new WithdrawalError(`You must finish at least ${minGamesPlayed} games before withdrawing.`);
    }

    // Bonus-funded winnings stay locked until the play-through is complete.
    const rolloverRemaining = Math.max(
      0,
      Number(user.wagerRequired || 0) - Number(user.totalWagered || 0)
    );
    const lockedWinning = Math.min(Number(user.winningBalance || 0), rolloverRemaining);
    const withdrawableWinning = Math.max(0, Number(user.winningBalance || 0) - lockedWinning);
    const available = Number(user.depositBalance || 0) + withdrawableWinning;

    if (available < amount) {
      if (lockedWinning > 0) {
        throw new WithdrawalError(
          `${lockedWinning.toFixed(2)} ETB of winnings is still locked by the bonus play-through. Wager ${rolloverRemaining.toFixed(2)} ETB more to unlock it.`,
          400,
          'WAGER_LOCKED'
        );
      }
      throw new WithdrawalError('Insufficient withdrawable funds.', 400, 'INSUFFICIENT_BALANCE');
    }

    const fromWinning = Math.min(withdrawableWinning, amount);
    const fromDeposit = amount - fromWinning;

    const updatedUser = await tx.user.update({
      where: { id: user.id },
      data: {
        winningBalance: Number(user.winningBalance || 0) - fromWinning,
        depositBalance: Number(user.depositBalance || 0) - fromDeposit,
        phoneNumber: digits
      }
    });

    const payout = await tx.transaction.create({
      data: {
        userId: user.id,
        amount,
        type: 'WITHDRAW',
        status: 'PENDING',
        reference: makeReference('WD'),
        payoutPhone: digits,
        payoutName,
        metadata: {
          fromWinning,
          fromDeposit,
          fee: withdrawalFee,
          feeMode,
          finalAmount: Math.round((amount - withdrawalFee) * 100) / 100
        }
      }
    });

    return {
      payout,
      user: updatedUser,
      fee: withdrawalFee,
      finalAmount: Math.round((amount - withdrawalFee) * 100) / 100
    };
  });

  // Notify the player in Telegram that the request was received (best effort).
  if (bot && options.notifyUser !== false) {
    const playerText =
      '⏳ የገንዘብ ማውጣት ጥያቄዎ ተልኳል።\n\n' +
      `መጠን: ${amount.toFixed(2)} ብር\n` +
      `ክፍያ: ${result.fee.toFixed(2)} ብር\n` +
      `የሚቀበሉት: ${result.finalAmount.toFixed(2)} ብር\n` +
      `ስልክ: ${payoutPhoneRaw}\n` +
      `ማጣቀሻ: ${result.payout.reference}\n\n` +
      'አስተዳዳሪው ያረጋግጠው ከዚያም ገንዘቡን ይልካል።';
    bot.telegram.sendMessage(telegramId, playerText).catch(() => undefined);
  }

  // Notify the admin Telegram accounts (from super admin settings, env fallback).
  const adminIds = adminTelegramIdsOf(settings);
  if (adminIds.length > 0 && bot) {
    const playerName = result.user.username ? `@${result.user.username}` : result.user.id;
    const text =
      `💸 New withdrawal request\n` +
      `Player: ${playerName} (${result.user.firstName || '-'} ${result.user.lastName || ''})\n` +
      `Telegram ID: ${telegramId}\n` +
      `Amount: ${amount.toFixed(2)} ETB\n` +
      `Fee: ${result.fee.toFixed(2)} ETB\n` +
      `Net to send: ${result.finalAmount.toFixed(2)} ETB\n` +
      `Phone: ${payoutPhoneRaw}\n` +
      `Account name: ${payoutName || '-'}\n` +
      `Ref: ${result.payout.reference}`;
    Promise.all(
      adminIds.map((adminId) => bot!.telegram.sendMessage(adminId, text).catch(() => undefined))
    ).catch(() => undefined);
  }

  return result;
}

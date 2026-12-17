// Referral earnings. Called inside the same database transaction that completes
// a deposit, so a referrer is paid only when the deposit is genuinely credited.

import crypto from 'crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '../db';

function makeReference(prefix: string): string {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

// Pay the one-time referral bonus when a friend joins with the invite link.
// The referrer sees the money at once; the friend still gets the welcome
// bonus. Deposit commission is separate and stays in creditReferralForDeposit.
export async function creditReferralForSignup(
  tx: Prisma.TransactionClient,
  referredUserId: string,
  settings: any
) {
  const referred = await tx.user.findUnique({
    where: { id: referredUserId },
    select: { id: true, referredById: true, referralRewardedAt: true }
  });
  if (!referred?.referredById || referred.referralRewardedAt) return 0;

  const oneTime = Math.max(0, Number(settings?.referralBonus ?? 0));
  if (oneTime <= 0) return 0;

  const referrer = await tx.user.findUnique({
    where: { id: referred.referredById },
    select: { id: true, referralEarnings: true }
  });
  if (!referrer || referrer.id === referredUserId) return 0;

  const cap = Math.max(0, Number(settings?.referralMaxPerUser ?? 0));
  let credit = oneTime;
  if (cap > 0) {
    credit = Math.min(credit, Math.max(0, cap - Number(referrer.referralEarnings || 0)));
  }
  credit = Math.round(credit * 100) / 100;
  if (credit <= 0) return 0;

  await tx.user.update({
    where: { id: referrer.id },
    data: {
      winningBalance: { increment: credit },
      referralEarnings: { increment: credit }
    }
  });
  await tx.transaction.create({
    data: {
      userId: referrer.id,
      amount: credit,
      type: 'REFERRAL',
      status: 'COMPLETED',
      reference: makeReference('REF'),
      metadata: { referredUserId, source: 'signup' }
    }
  });
  await tx.user.update({
    where: { id: referredUserId },
    data: { referralRewardedAt: new Date() }
  });
  return credit;
}

// Attach a new player to their referrer once, then pay the signup bonus.
// A player who already deposited cannot be attached to a referrer.
export async function attachReferral(
  referredUserId: string,
  rawCode: unknown,
  settings: any
): Promise<boolean> {
  const code = String(rawCode ?? '')
    .trim()
    .replace(/^ref[_-]?/i, '');
  if (!code) return false;

  const referred = await prisma.user.findUnique({
    where: { id: referredUserId },
    select: { id: true, referredById: true }
  });
  if (!referred || referred.referredById) return false;

  const referrer = await prisma.user.findUnique({
    where: { referralCode: code },
    select: { id: true }
  });
  if (!referrer || referrer.id === referredUserId) return false;

  const completedDeposits = await prisma.transaction.count({
    where: { userId: referredUserId, type: 'DEPOSIT', status: 'COMPLETED' }
  });
  if (completedDeposits > 0) return false;

  return prisma.$transaction(async (tx) => {
    const updated = await tx.user.updateMany({
      where: { id: referredUserId, referredById: null },
      data: { referredById: referrer.id }
    });
    if (updated.count === 0) return false;
    await creditReferralForSignup(tx, referredUserId, settings);
    return true;
  });
}

// Older referred players joined before the signup bonus existed. Pay the
// referrer once when such a player becomes active again.
export async function ensureSignupReferralPaid(referredUserId: string, settings: any): Promise<void> {
  const referred = await prisma.user.findUnique({
    where: { id: referredUserId },
    select: { referredById: true, referralRewardedAt: true }
  });
  if (!referred?.referredById || referred.referralRewardedAt) return;
  await prisma
    .$transaction(async (tx) => {
      await creditReferralForSignup(tx, referredUserId, settings);
    })
    .catch(() => undefined);
}

export async function creditReferralForDeposit(
  tx: Prisma.TransactionClient,
  referredUserId: string,
  depositAmount: number,
  settings: any
) {
  const referred = await tx.user.findUnique({
    where: { id: referredUserId },
    select: { id: true, referredById: true, referralRewardedAt: true }
  });
  if (!referred?.referredById) return;

  const oneTime = Math.max(0, Number(settings?.referralBonus ?? 0));
  const commissionPct = Math.max(0, Number(settings?.referralCommissionPct ?? 0));
  const minDeposit = Math.max(0, Number(settings?.referralMinDeposit ?? 50));
  const cap = Math.max(0, Number(settings?.referralMaxPerUser ?? 0));
  if (oneTime <= 0 && commissionPct <= 0) return;

  const referrer = await tx.user.findUnique({
    where: { id: referred.referredById },
    select: { id: true, referralEarnings: true }
  });
  if (!referrer || referrer.id === referredUserId) return;

  let credit = 0;
  let rewardOneTime = false;
  if (!referred.referralRewardedAt && oneTime > 0) {
    const totals = await tx.transaction.aggregate({
      where: { userId: referredUserId, type: 'DEPOSIT', status: 'COMPLETED' },
      _sum: { amount: true }
    });
    if (Number(totals._sum.amount || 0) >= minDeposit) {
      credit += oneTime;
      rewardOneTime = true;
    }
  }
  if (commissionPct > 0 && depositAmount > 0) {
    credit += (depositAmount * commissionPct) / 100;
  }
  credit = Math.round(credit * 100) / 100;
  if (credit <= 0) return;

  if (cap > 0) {
    credit = Math.min(credit, Math.max(0, cap - Number(referrer.referralEarnings || 0)));
  }
  credit = Math.round(credit * 100) / 100;
  // A capped reward is not paid, so leave the one-time bonus open for the next
  // deposit instead of marking it as given.
  if (credit <= 0) return;

  await tx.user.update({
    where: { id: referrer.id },
    data: {
      winningBalance: { increment: credit },
      referralEarnings: { increment: credit }
    }
  });
  await tx.transaction.create({
    data: {
      userId: referrer.id,
      amount: credit,
      type: 'REFERRAL',
      status: 'COMPLETED',
      reference: makeReference('REF'),
      metadata: { referredUserId }
    }
  });
  if (rewardOneTime) {
    await tx.user.update({
      where: { id: referredUserId },
      data: { referralRewardedAt: new Date() }
    });
  }
}

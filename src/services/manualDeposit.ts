// Manual deposit lifecycle: verify, credit once, reject, or leave pending for
// the admin. The same helpers are used by the deposit route, the admin queue and
// the background sweeper, so money can only be added one time.

import { prisma } from '../db';
import { config } from '../config';
import { getSettings } from '../game/engine';
import { manualAccountsOf, type ManualAccount } from '../paymentAccounts';
import { bot, io } from '../server';
import { creditReferralForDeposit } from './referrals';
import { amharicReason } from './amharicMessages';
import { checkReceipt, type ReceiptCheck } from './receiptVerifier';

// The check runs by itself until the deposit is 24 hours old. Early retries
// are quick; later ones slow down to once an hour so the bank is not spammed.
const MAX_ATTEMPTS = 48;
const RETRY_MINUTES = [1, 2, 5, 10, 20, 30, 60];
const inFlight = new Set<string>();

type DepositUser = {
  id: string;
  telegramId: string;
  username: string | null;
  firstName: string | null;
  phoneNumber: string | null;
};

type DepositRow = {
  id: string;
  userId: string;
  amount: number;
  status: 'PENDING' | 'COMPLETED' | 'FAILED';
  type: string;
  paymentMethod: string | null;
  proofRef: string | null;
  proofImageBytes?: Uint8Array | Buffer | null;
  proofImageType?: string | null;
  proofImageName?: string | null;
  reference: string;
  metadata: unknown;
  user?: DepositUser | null;
};

type VerifyResult = {
  outcome: 'VERIFIED' | 'FAILED' | 'UNVERIFIABLE' | 'PENDING' | 'COMPLETED';
  reason: string;
  check?: ReceiptCheck;
};

function metadataOf(raw: unknown): Record<string, any> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? { ...(raw as Record<string, any>) }
    : {};
}

function money(value: number): string {
  return Number(value || 0).toFixed(2);
}

function friendlyReason(reason: string): string {
  return amharicReason(reason);
}

async function notifyPlayer(
  deposit: DepositRow,
  status: 'COMPLETED' | 'FAILED' | 'PENDING',
  message: string,
  reason?: string | null
) {
  const telegramId = deposit.user?.telegramId;
  if (telegramId && bot) {
    bot.telegram.sendMessage(telegramId, message).catch(() => undefined);
  }
  if (telegramId) {
    io.to(`user:${telegramId}`).emit('deposit_updated', {
      userId: deposit.userId,
      status,
      amount: deposit.amount,
      reason: reason || null,
      message,
      txRef: deposit.reference
    });
  }
}

function receiptSummary(check: ReceiptCheck) {
  const receipt = check.receipt;
  return {
    outcome: check.outcome,
    reason: check.reason,
    amount: receipt?.amount ?? check.amount ?? null,
    account: receipt?.account ?? check.account ?? null,
    name: receipt?.name ?? check.name ?? null,
    payerName: receipt?.payerName ?? null,
    payerPhone: receipt?.payerPhone ?? check.payer ?? null,
    status: receipt?.status ?? check.status ?? null,
    reference: receipt?.reference ?? check.reference ?? null,
    date: receipt?.paidAt ? receipt.paidAt.toISOString() : receipt?.rawDate ?? check.date ?? null,
    checkedAt: new Date().toISOString()
  };
}

async function loadDeposit(depositId: string): Promise<DepositRow | null> {
  return prisma.transaction.findUnique({
    where: { id: depositId },
    select: {
      id: true,
      userId: true,
      amount: true,
      status: true,
      type: true,
      paymentMethod: true,
      proofRef: true,
      proofImageBytes: true,
      proofImageType: true,
      proofImageName: true,
      reference: true,
      metadata: true,
      user: {
        select: { id: true, telegramId: true, username: true, firstName: true, phoneNumber: true }
      }
    }
  }) as Promise<DepositRow | null>;
}

// Credit a pending manual deposit exactly once, inside one database
// transaction. The status guard makes a concurrent admin approval harmless.
export async function creditManualDeposit(
  depositId: string,
  options: {
    processedBy: string;
    metadata?: Record<string, any>;
    override?: boolean;
    overrideReason?: string;
    // Reference read from a screenshot. Only stored when the row has none yet.
    proofRef?: string | null;
  }
): Promise<{ credited: boolean; deposit: DepositRow | null; duplicateRef?: string }> {
  const deposit = await loadDeposit(depositId);
  if (!deposit) return { credited: false, deposit: null };
  if (deposit.status !== 'PENDING' || deposit.type !== 'DEPOSIT' || deposit.paymentMethod !== 'MANUAL') {
    return { credited: false, deposit };
  }

  const settings = await getSettings();
  const existing = metadataOf(deposit.metadata);
  const metadata: Record<string, any> = {
    ...existing,
    ...(options.metadata || {}),
    checkedAt: new Date().toISOString(),
    checkedBy: options.processedBy,
    proofRef: deposit.proofRef,
    override: Boolean(options.override),
    overrideReason: options.overrideReason || null
  };

  // A screenshot-only deposit has no reference until OCR reads one. It still has
  // to be unique, otherwise the same screenshot could be credited twice.
  const candidateRef = String(
    options.proofRef || deposit.proofRef || metadata.parsedReceipt?.reference || ''
  ).trim();
  let proofRefToSet: string | null = null;
  if (!deposit.proofRef && candidateRef) {
    const used = await prisma.transaction.findFirst({
      where: {
        proofRef: candidateRef,
        status: { in: ['PENDING', 'COMPLETED'] },
        id: { not: deposit.id }
      },
      select: { id: true }
    });
    if (used) return { credited: false, deposit, duplicateRef: candidateRef };
    proofRefToSet = candidateRef;
    metadata.proofRef = candidateRef;
  }

  // The player may send more than the amount they typed. Credit the amount on
  // the receipt when it is higher, and keep the typed amount in metadata.
  const declaredAmount = Math.round(Number(deposit.amount) * 100) / 100;
  const receiptAmount = Math.round(Number(metadata.parsedReceipt?.amount ?? 0) * 100) / 100;
  const creditedAmount = receiptAmount > declaredAmount ? receiptAmount : declaredAmount;
  if (creditedAmount > declaredAmount) {
    metadata.declaredAmount = declaredAmount;
    metadata.creditedAmount = creditedAmount;
  }

  let credited = false;
  await prisma.$transaction(async (tx) => {
    const completed = await tx.transaction.updateMany({
      where: { id: deposit.id, status: 'PENDING' },
      data: {
        status: 'COMPLETED',
        amount: creditedAmount,
        processedBy: options.processedBy,
        ...(proofRefToSet ? { proofRef: proofRefToSet } : {}),
        metadata
      }
    });
    if (completed.count === 0) return;

    await tx.user.update({
      where: { id: deposit.userId },
      data: {
        depositBalance: { increment: creditedAmount },
        // Save the paying number only now that the receipt is confirmed, and
        // only when the player has no number stored yet.
        ...(deposit.user?.phoneNumber
          ? {}
          : {
              phoneNumber: String(existing.payerPhone || '').replace(/\D/g, '') || null
            })
      }
    });
    await creditReferralForDeposit(tx, deposit.userId, creditedAmount, settings);
    credited = true;
  });

  if (!credited) return { credited: false, deposit };

  const updatedDeposit = { ...deposit, amount: creditedAmount };
  const message =
    creditedAmount > declaredAmount
      ? `✅ ተቀማጭዎ ተረጋግጧል።\n` +
        `ያስገቡት ${money(declaredAmount)} ብር ነው፤ ደረሰቡ ግን ${money(creditedAmount)} ብር ያሳያል።\n` +
        `${money(creditedAmount)} ብር ወደ ሂሳብዎ ተጨምሯል። አሁን መጫወት ይችላሉ።`
      : `✅ የ${money(creditedAmount)} ብር ተቀማጭዎ ተረጋግጧል። አሁን መጫወት ይችላሉ።`;
  await notifyPlayer(updatedDeposit, 'COMPLETED', message);
  return { credited: true, deposit: updatedDeposit };
}

// Reject a pending manual deposit. proofRef is cleared so a genuinely paid
// receipt (for example one entered against the wrong account) can be reused by
// its real owner; the original value stays in metadata for the audit trail.
export async function rejectManualDeposit(
  depositId: string,
  options: { processedBy: string; reason: string; metadata?: Record<string, any>; notify?: boolean }
): Promise<{ rejected: boolean; deposit: DepositRow | null }> {
  const deposit = await loadDeposit(depositId);
  if (!deposit) return { rejected: false, deposit: null };
  if (deposit.status !== 'PENDING' || deposit.type !== 'DEPOSIT' || deposit.paymentMethod !== 'MANUAL') {
    return { rejected: false, deposit };
  }

  const existing = metadataOf(deposit.metadata);
  const metadata = {
    ...existing,
    ...(options.metadata || {}),
    checkedAt: new Date().toISOString(),
    checkedBy: options.processedBy,
    rejectReason: options.reason,
    originalProofRef: existing.originalProofRef || deposit.proofRef
  };

  const updated = await prisma.transaction.updateMany({
    where: { id: deposit.id, status: 'PENDING' },
    data: {
      status: 'FAILED',
      processedBy: options.processedBy,
      proofRef: null,
      metadata
    }
  });

  if (updated.count === 0) return { rejected: false, deposit };

  if (options.notify !== false) {
    await notifyPlayer(
      deposit,
      'FAILED',
      `⚠ የ${money(deposit.amount)} ብር ተቀማጭዎ አልተረጋገጠም።\n` +
        `${friendlyReason(options.reason)}\n` +
        `ወደ ሂሳብዎ ገንዘብ አልተጨመረም። እባክዎ ድጋፍ ያግኙ።`,
      options.reason
    );
  }
  return { rejected: true, deposit };
}

function retryDelayMinutes(attempts: number): number {
  const index = Math.min(Math.max(attempts - 1, 0), RETRY_MINUTES.length - 1);
  return RETRY_MINUTES[index] ?? 10;
}

// Run the public receipt check once and apply the result. Safe to call more
// than once: the credit/reject helpers check the status atomically.
export async function runManualVerification(depositId: string): Promise<VerifyResult> {
  if (inFlight.has(depositId)) {
    return { outcome: 'PENDING', reason: 'A check is already running' };
  }
  inFlight.add(depositId);

  try {
    const deposit = await loadDeposit(depositId);
    if (!deposit) return { outcome: 'FAILED', reason: 'Deposit not found' };
    if (deposit.status !== 'PENDING') {
      return { outcome: deposit.status === 'COMPLETED' ? 'COMPLETED' : 'FAILED', reason: 'This deposit is already processed' };
    }
    if (deposit.type !== 'DEPOSIT' || deposit.paymentMethod !== 'MANUAL') {
      return { outcome: 'FAILED', reason: 'This is not a manual deposit' };
    }

    const metadata = metadataOf(deposit.metadata);
    const settings = await getSettings();
    const accounts = manualAccountsOf(settings);
    const method = String(metadata.payMethod || '').toUpperCase();
    const accountNumber = String(metadata.accountNumber || '').replace(/\D/g, '');
    const account =
      accounts.find((item) => item.method === method && item.number === accountNumber) ||
      accounts.find((item) => item.method === method) ||
      null;

    const proofRef = String(deposit.proofRef || metadata.originalProofRef || '').trim();
    const ocrImage = deposit.proofImageBytes ? Buffer.from(deposit.proofImageBytes) : undefined;
    const attempts = Number(metadata.verifyAttempts || 0) + 1;

    if (!account || (!proofRef && !ocrImage)) {
      const reason = !proofRef && !ocrImage
        ? 'The receipt details are missing'
        : 'The payment account for this deposit is no longer configured';
      await prisma.transaction.update({
        where: { id: deposit.id },
        data: {
          metadata: {
            ...metadata,
            autoCheck: 'UNVERIFIABLE',
            autoReason: reason,
            autoCheckedAt: new Date().toISOString(),
            verifyAttempts: attempts
          }
        }
      });
      return { outcome: 'UNVERIFIABLE', reason };
    }

    const maxAgeMinutes = Math.max(0, Number(settings?.manualReceiptMaxAgeMinutes ?? 1440));
    const check = await checkReceipt(account as ManualAccount, proofRef, Number(deposit.amount), {
      maxAgeMinutes,
      payerPhone: metadata.payerPhone || null,
      proxyUrl: String(settings?.telebirrProxyUrl || '').trim() || undefined,
      image: ocrImage,
      imageType: deposit.proofImageType || undefined
    });

    const baseMetadata = {
      ...metadata,
      autoCheck: check.outcome,
      autoReason: check.reason,
      autoCheckedAt: new Date().toISOString(),
      verifyAttempts: attempts,
      receiptSource: check.source || 'bank',
      ocrText: check.source === 'screenshot' ? String(check.receipt?.fields?.text || '').slice(0, 1500) : null,
      parsedReceipt: receiptSummary(check)
    };

    if (check.outcome === 'VERIFIED') {
      const credit = await creditManualDeposit(deposit.id, {
        processedBy: 'auto-verifier',
        metadata: baseMetadata,
        proofRef: check.reference || null
      });
      if (credit.duplicateRef) {
        // The same receipt (often the same screenshot) was already credited.
        const reason = 'This transaction number was already used';
        await rejectManualDeposit(deposit.id, {
          processedBy: 'auto-verifier',
          reason,
          metadata: { ...baseMetadata, autoCheck: 'FAILED', autoReason: reason },
          notify: true
        });
        return { outcome: 'FAILED', reason, check };
      }
      if (!credit.credited) {
        // Another check, a player poll or an admin changed the row while this
        // check was running. Report what actually happened, not the stale read.
        const current = await loadDeposit(deposit.id);
        return current?.status === 'COMPLETED'
          ? { outcome: 'COMPLETED', reason: 'This deposit was already credited', check }
          : { outcome: 'FAILED', reason: 'This deposit was already processed', check };
      }
      return { outcome: 'VERIFIED', reason: check.reason, check };
    }

    if (check.outcome === 'FAILED') {
      await rejectManualDeposit(deposit.id, {
        processedBy: 'auto-verifier',
        reason: check.reason,
        metadata: baseMetadata,
        // The player gets one clear message; the admin queue still shows it.
        notify: true
      });
      return { outcome: 'FAILED', reason: check.reason, check };
    }

    // UNVERIFIABLE: keep the deposit pending and retry later. Tell the player
    // once, not on every retry.
    const nextCheckAt = new Date(Date.now() + retryDelayMinutes(attempts) * 60_000).toISOString();
    await prisma.transaction.updateMany({
      where: { id: deposit.id, status: 'PENDING' },
      data: { metadata: { ...baseMetadata, nextCheckAt } }
    });

    if (attempts === 1) {
      await notifyPlayer(
        deposit,
        'PENDING',
        `የ${money(deposit.amount)} ብር ተቀማጭዎን ተቀብለናል። እየተመረመረ ነው።\n` +
          `እባክዎ ይጠብቁ። ሲረጋገጥ እናሳውቅዎታል።`,
        check.reason
      );
    }

    return { outcome: 'UNVERIFIABLE', reason: check.reason, check };
  } catch (error: any) {
    console.error('[manual-deposit] verification failed:', error);
    return { outcome: 'UNVERIFIABLE', reason: 'The check could not run right now' };
  } finally {
    inFlight.delete(depositId);
  }
}

// Retry recent pending deposits whose check failed or timed out. Runs on boot
// and every minute, so a slow bank response never leaves money in limbo.
export async function sweepPendingManualDeposits(limit = 5): Promise<number> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const deposits = await prisma.transaction.findMany({
    where: {
      type: 'DEPOSIT',
      paymentMethod: 'MANUAL',
      status: 'PENDING',
      createdAt: { gte: since }
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: { id: true, metadata: true }
  });

  let checked = 0;
  for (const deposit of deposits) {
    const metadata = metadataOf(deposit.metadata);
    if (Number(metadata.verifyAttempts || 0) >= MAX_ATTEMPTS) continue;
    const nextCheckAt = metadata.nextCheckAt ? new Date(metadata.nextCheckAt).getTime() : 0;
    if (nextCheckAt && nextCheckAt > Date.now()) continue;
    await runManualVerification(deposit.id);
    checked += 1;
  }
  return checked;
}

let sweeperTimer: NodeJS.Timeout | null = null;

export function startManualDepositSweeper() {
  if (sweeperTimer) return;
  // Give the bot and the schema a moment to come up after a deploy.
  const first = setTimeout(() => {
    sweepPendingManualDeposits().catch((error) =>
      console.error('[manual-deposit] first sweep failed:', error?.message || error)
    );
  }, 20_000);
  first.unref();

  sweeperTimer = setInterval(() => {
    sweepPendingManualDeposits().catch((error) =>
      console.error('[manual-deposit] sweep failed:', error?.message || error)
    );
  }, 60_000);
  sweeperTimer.unref();

  if (config.isProduction) {
    console.log('[manual-deposit] background receipt checks started');
  }
}

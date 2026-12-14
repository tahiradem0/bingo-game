import { prisma } from '../db';

const round2 = (value: number) => Math.round(value * 100) / 100;

type UserRefund = {
  cards: number;
  bonus: number;
  deposit: number;
  winning: number;
  wager: number;
};

/**
 * Refund every card in a waiting round, back to the balance it was paid from.
 * The engine uses this when a round cannot start (too few players), so a lone
 * player is never charged. Safe to call twice: the second call finds no cards.
 */
export async function refundWaitingGame(gameId: string) {
  const result = await prisma.$transaction(async (tx) => {
    const cards = await tx.card.findMany({
      where: { gameId },
      select: {
        userId: true,
        bonusStake: true,
        depositStake: true,
        winningStake: true,
        wagerApplied: true
      }
    });
    if (cards.length === 0) return { users: 0, total: 0 };

    const byUser = new Map<string, UserRefund>();
    for (const card of cards) {
      const entry = byUser.get(card.userId) || {
        cards: 0,
        bonus: 0,
        deposit: 0,
        winning: 0,
        wager: 0
      };
      entry.cards += 1;
      entry.bonus += Math.max(0, Number(card.bonusStake || 0));
      entry.deposit += Math.max(0, Number(card.depositStake || 0));
      entry.winning += Math.max(0, Number(card.winningStake || 0));
      entry.wager += Math.max(0, Number(card.wagerApplied || 0));
      byUser.set(card.userId, entry);
    }

    let total = 0;
    for (const [userId, entry] of byUser) {
      const bonus = round2(entry.bonus);
      const deposit = round2(entry.deposit);
      const winning = round2(entry.winning);
      const wager = round2(entry.wager);
      total += bonus + deposit + winning;

      await tx.card.deleteMany({ where: { gameId, userId } });
      await tx.user.update({
        where: { id: userId },
        data: {
          welcomeBonus: { increment: bonus },
          depositBalance: { increment: deposit },
          winningBalance: { increment: winning },
          wagerRequired: { increment: wager },
          totalWagered: { decrement: round2(bonus + deposit + winning) }
        }
      });
    }

    // Every card is refunded, so the round keeps no pot and no house fee.
    await tx.game.update({
      where: { id: gameId },
      data: { prizePool: 0, platformFee: 0, playerCount: 0 }
    });

    return { users: byUser.size, total: round2(total) };
  }, { maxWait: 20000, timeout: 30000 });

  return result;
}

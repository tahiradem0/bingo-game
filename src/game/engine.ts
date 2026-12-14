import crypto from 'crypto';
import { prisma } from '../db';
import { io } from '../server';
import { checkBingo, splitPrizePool } from '../gameEngine';
import { refundWaitingGame } from './refund';
import { promoKeyboard, DEFAULT_PROMO_BUTTON } from '../bot/promo';

const serverId = crypto.randomUUID();
const isProduction = process.env.NODE_ENV === 'production';

// Give production environments a head start to claim leadership.
const LEADER_STALE_MS = isProduction ? 15000 : 20000;
const LOOP_MS = 250;
// Kept short so a winner announcement (game_ended broadcast) reaches players
// immediately after the BINGO/grace window closes.
const GRACE_MS = 1000;
// Short so a newly waiting game becomes playable quickly.
const NEW_GAME_DELAY_MS = 1500;

let isEngineRunning = false;
let lastEmittedStartTime: string | null = null;

type Winner = { userId: string; cardId: string; username: string };
type GraceState = { endTime: number; winners: Winner[] };

const gracePeriods = new Map<string, GraceState>();
const drawnSets = new Map<string, Set<number>>();
const endingGames = new Set<string>();

export const gameState = {
  activeGameId: null as string | null,
  waitingGameId: null as string | null,
  waitingStartTime: null as Date | null,
  lastDrawTime: 0,
  isSpawningNewGame: false
};

export const getEngineDebugState = () => ({
  serverId,
  isEngineRunning,
  gameState,
  lastEmittedStartTime,
  gracePeriods: Array.from(gracePeriods.entries()),
  trackedDraws: Array.from(drawnSets.entries()).map(([gameId, set]) => [gameId, set.size])
});

export async function startEngine() {
  if (isEngineRunning) return;
  isEngineRunning = true;
  console.log('Starting Game Engine loop...');
  // Ensure the singleton settings row exists on a fresh database.
  await getSettings().catch((error) => console.error('Failed to initialize settings:', error));
  runLoop();
}

export function stopEngine() {
  isEngineRunning = false;
  console.log('Engine stopped cleanly.');
}

export function sendSyncToSocket(socket: any) {
  if (gameState.activeGameId) {
    socket.emit('game_started', { gameId: gameState.activeGameId });
  } else if (gameState.waitingGameId && gameState.waitingStartTime) {
    socket.emit('game_sync', {
      gameId: gameState.waitingGameId,
      startTime: gameState.waitingStartTime.toISOString(),
      serverTime: Date.now()
    });
  }
}

async function runLoop() {
  if (!isEngineRunning) return;
  await engineLoop();
  setTimeout(runLoop, LOOP_MS);
}

let cachedSettings: any = null;
let lastSettingsFetch = 0;

export async function getSettings() {
  const now = Date.now();
  if (!cachedSettings || now - lastSettingsFetch > 5000) {
    let settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
    if (!settings) {
      try {
        settings = await prisma.settings.create({ data: { id: 'singleton' } });
      } catch (error: any) {
        // Another instance may have created it first.
        if (error?.code !== 'P2002') throw error;
        settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
      }
    }
    cachedSettings = settings;
    lastSettingsFetch = now;
  }
  return cachedSettings;
}

export function invalidateSettingsCache() {
  cachedSettings = null;
  lastSettingsFetch = 0;
}

async function syncCacheFromDB() {
  const [active, waiting] = await Promise.all([
    prisma.game.findFirst({
      where: { status: 'ACTIVE' },
      orderBy: { createdAt: 'desc' },
      select: { id: true }
    }),
    prisma.game.findFirst({
      where: { status: 'WAITING' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, startTime: true }
    })
  ]);

  gameState.activeGameId = active?.id || null;
  gameState.waitingGameId = waiting?.id || null;
  gameState.waitingStartTime = waiting?.startTime || null;
}

export function invalidateGameCache() {
  gameState.activeGameId = null;
  gameState.waitingGameId = null;
  gameState.waitingStartTime = null;
}

/**
 * Register a valid BINGO call. The first call opens a short grace window;
 * any other valid call for the same game inside that window joins the pot.
 * Grace state is keyed by game id so overlapping rounds cannot mix winners.
 */
export async function registerBingoCall(
  gameId: string,
  userId: string,
  cardId: string,
  username: string
): Promise<{ success: boolean; reason?: string }> {
  if (gameState.activeGameId !== gameId) {
    await syncCacheFromDB();
  }
  if (gameState.activeGameId !== gameId) {
    return { success: false, reason: 'This round is not active anymore.' };
  }

  const now = Date.now();
  let grace = gracePeriods.get(gameId);
  if (!grace) {
    grace = { endTime: now + GRACE_MS, winners: [] };
    gracePeriods.set(gameId, grace);
    console.log(`Grace period started for game ${gameId} (${GRACE_MS}ms).`);
  }

  if (now > grace.endTime) {
    // The server check may already have registered this player. A late phone
    // call must not look like a loss while the payout is on its way.
    if (grace.winners.some((winner) => winner.userId === userId)) {
      return { success: true };
    }
    return { success: false, reason: 'Too late! This round has already been settled.' };
  }

  if (!grace.winners.some((winner) => winner.userId === userId)) {
    grace.winners.push({ userId, cardId, username });
    console.log(`Registered BINGO for ${username} in game ${gameId}.`);
  }
  return { success: true };
}

/**
 * Server-side win check. After each draw the server checks every card in the
 * round. If a card has a line, the server opens the grace window itself and
 * registers that player, so the win is paid even when the phone is slow, asleep
 * or offline. All cards are checked on the same draw, so two players who win
 * together are both registered and share the pot.
 */
async function checkServerBingo(gameId: string, drawnNumbers: number[]) {
  if (endingGames.has(gameId)) return;

  // Do not add winners after the grace window closed: settlement is running.
  const openGrace = gracePeriods.get(gameId);
  if (openGrace && Date.now() > openGrace.endTime) return;

  const cards = await prisma.card.findMany({
    where: { gameId, isDisqualified: false },
    select: {
      id: true,
      userId: true,
      gridData: true,
      user: { select: { username: true, firstName: true } }
    }
  });

  const winners: Winner[] = [];
  for (const card of cards) {
    if (winners.some((winner) => winner.userId === card.userId)) continue;
    if (!checkBingo(card.gridData as number[][], drawnNumbers)) continue;
    winners.push({
      userId: card.userId,
      cardId: card.id,
      username: card.user?.username || card.user?.firstName || 'A Player'
    });
  }

  if (winners.length === 0) return;

  // A fast phone may have called BINGO first and opened the grace window.
  // Merge the server-found winners into it, so nobody who won on this same
  // draw loses the tie because their phone was slower.
  if (openGrace) {
    let added = 0;
    for (const winner of winners) {
      if (openGrace.winners.some((known) => known.userId === winner.userId)) continue;
      openGrace.winners.push(winner);
      added++;
    }
    if (added > 0) {
      console.log(`Server added ${added} winner(s) to the open grace window of game ${gameId}.`);
    }
    return;
  }

  gracePeriods.set(gameId, { endTime: Date.now() + GRACE_MS, winners });
  console.log(`Server detected ${winners.length} winning card(s) in game ${gameId}.`);
}

async function incrementGamesPlayed(gameId: string) {
  const participants = await prisma.card.findMany({
    where: { gameId },
    select: { userId: true },
    distinct: ['userId']
  });
  const userIds = participants.map((participant) => participant.userId);
  if (userIds.length === 0) return;
  await prisma.user.updateMany({
    where: { id: { in: userIds } },
    data: { gamesPlayed: { increment: 1 } }
  });
}

const cleanupGame = (gameId: string) => {
  gracePeriods.delete(gameId);
  drawnSets.delete(gameId);
};

async function processGameFinish(gameId: string) {
  if (endingGames.has(gameId)) return;
  endingGames.add(gameId);

  const grace = gracePeriods.get(gameId);
  const winners = grace?.winners ? [...grace.winners] : [];
  const wasActive = gameState.activeGameId === gameId;
  if (wasActive) gameState.activeGameId = null;
  let shouldSpawnNextGame = true;

  try {
    const finishedGame = await prisma.game.findUnique({
      where: { id: gameId },
      select: { id: true, drawnNumbers: true, prizePool: true }
    });
    if (!finishedGame) return;
    const drawnNumbers = finishedGame.drawnNumbers || [];

    if (winners.length === 0) {
      const finished = await prisma.game.updateMany({
        where: { id: gameId, status: 'ACTIVE' },
        data: { status: 'FINISHED', endTime: new Date() }
      });
      // Another process may have already settled this round.
      if (finished.count === 0) {
        cleanupGame(gameId);
        return;
      }

      await incrementGamesPlayed(gameId);
      cleanupGame(gameId);
      io.emit('game_ended', {
        gameId,
        message: 'No BINGO this round. Try the next one!',
        winners: [],
        prize: 0,
        drawnNumbers,
        lastDrawnNumber: drawnNumbers[drawnNumbers.length - 1]
      });
    } else {
      const settings = await getSettings();
      const feePct = settings?.platformFeePct ?? 10;
      const cardPrice = Number(settings?.cardPrice ?? 10);
      const wagerMultiplier = Math.max(0, Number(settings?.wagerMultiplier ?? 5));
      const capEnabled = Boolean(settings?.bonusWinCapEnabled);
      const winCap = Math.max(0, Number(settings?.bonusWinCap ?? 0));
      const jackpotEnabled = Boolean(settings?.jackpotEnabled);
      const jackpotMaxCalls = Math.max(1, Number(settings?.jackpotMaxCalls ?? 18));
      const jackpotAmount =
        jackpotEnabled && drawnNumbers.length <= jackpotMaxCalls
          ? Math.max(0, Number(settings?.jackpotBalance || 0), Number(settings?.jackpotSeed || 0))
          : 0;

      const payouts = splitPrizePool(finishedGame.prizePool, feePct, winners.length);
      const splitPrize = payouts[0] ?? 0;
      const jackpotShares = jackpotAmount > 0 ? splitPrizePool(jackpotAmount, 0, winners.length) : [];

      // Settle the round and pay winners in one transaction. Only the process
      // that flips ACTIVE -> FINISHED is allowed to credit balances.
      const settled = await prisma.$transaction(async (tx) => {
        const updated = await tx.game.updateMany({
          where: { id: gameId, status: 'ACTIVE' },
          data: {
            status: 'FINISHED',
            endTime: new Date(),
            winnerIds: winners.map((winner) => winner.userId)
          }
        });
        if (updated.count === 0) return false;

        let totalCredited = 0;
        for (const [index, winner] of winners.entries()) {
          const card = await tx.card.findUnique({
            where: { id: winner.cardId },
            select: { bonusStake: true, depositStake: true, winningStake: true }
          });
          const stakeTotal =
            Number(card?.bonusStake || 0) +
            Number(card?.depositStake || 0) +
            Number(card?.winningStake || 0);
          const bonusRatio =
            stakeTotal > 0
              ? Math.min(1, Math.max(0, Number(card?.bonusStake || 0) / stakeTotal))
              : cardPrice > 0
                ? Math.min(1, Math.max(0, Number(card?.bonusStake || 0) / cardPrice))
                : 0;

          let winAmount = payouts[index] ?? 0;
          // Optional safety cap: a bonus-funded win can never exceed the cap.
          if (capEnabled && winCap > 0 && bonusRatio > 0) {
            winAmount = Math.min(winAmount, winCap);
          }
          const jackpotShare = jackpotShares[index] ?? 0;
          totalCredited += winAmount + jackpotShare;

          // Bonus play-through: only the bonus-funded share of a win is locked.
          const rollover = Math.round(winAmount * bonusRatio * wagerMultiplier * 100) / 100;

          await tx.card.update({
            where: { id: winner.cardId },
            data: { isWinner: true }
          });
          await tx.user.update({
            where: { id: winner.userId },
            data: {
              winningBalance: { increment: winAmount + jackpotShare },
              ...(rollover > 0 ? { wagerRequired: { increment: rollover } } : {})
            }
          });
          if (winAmount > 0) {
            await tx.transaction.create({
              data: {
                userId: winner.userId,
                amount: winAmount,
                type: 'WINNING',
                status: 'COMPLETED',
                reference: `WIN-${gameId.substring(0, 8)}-${winner.userId.substring(0, 4)}-${crypto
                  .randomBytes(3)
                  .toString('hex')}`,
                metadata: { bonusRatio, rollover }
              }
            });
          }
          if (jackpotShare > 0) {
            await tx.transaction.create({
              data: {
                userId: winner.userId,
                amount: jackpotShare,
                type: 'WINNING',
                status: 'COMPLETED',
                reference: `JACKPOT-${gameId.substring(0, 8)}-${winner.userId.substring(0, 4)}-${crypto
                  .randomBytes(3)
                  .toString('hex')}`,
                metadata: { jackpot: true }
              }
            });
          }
        }

        // The house keeps the rake plus any amount removed by the bonus cap.
        const feeOnly = Math.round((finishedGame.prizePool - (totalCredited - jackpotAmount)) * 100) / 100;

        await tx.game.update({
          where: { id: gameId },
          data: {
            platformFee: Math.max(0, feeOnly),
            jackpotWon: jackpotAmount,
            jackpotWinnerIds: jackpotAmount > 0 ? winners.map((winner) => winner.userId) : []
          }
        });

        if (jackpotAmount > 0) {
          await tx.settings.updateMany({
            where: { id: 'singleton' },
            data: { jackpotBalance: 0 }
          });
        }
        return true;
      });

      if (!settled) {
        cleanupGame(gameId);
        return;
      }
      await incrementGamesPlayed(gameId);
      cleanupGame(gameId);
      // The jackpot balance may have been reset inside the transaction.
      invalidateSettingsCache();

      const winnerNames = winners.map((winner) => winner.username).join(' & ');
      const splitText =
        winners.length > 1
          ? Math.min(...payouts) === Math.max(...payouts)
            ? `(Split pot! ${splitPrize.toFixed(2)} ETB each)`
            : `(Split pot! ${Math.min(...payouts).toFixed(2)}-${Math.max(...payouts).toFixed(2)} ETB each)`
          : `${splitPrize.toFixed(2)} ETB!`;
      const jackpotText =
        jackpotAmount > 0 ? ` + ${jackpotAmount.toFixed(2)} ETB JACKPOT!` : '';
      const firstWinnerCard = await prisma.card.findUnique({ where: { id: winners[0]!.cardId } });

      if (jackpotAmount > 0) {
        io.emit('jackpot_updated', {
          amount: Math.max(0, Number(settings?.jackpotSeed || 0)),
          winner: winnerNames
        });
      }

      io.emit('winner_ticker', {
        winners: winners.map((winner) => winner.username),
        prize: splitPrize,
        jackpot: jackpotAmount,
        endedAt: new Date().toISOString()
      });

      io.emit('game_ended', {
        gameId,
        winners: winners.map((winner) => winner.username),
        winnerIds: winners.map((winner) => winner.userId),
        prize: splitPrize,
        jackpotPrize: jackpotAmount,
        message: `BINGO! ${winnerNames} won ${splitText}${jackpotText}`,
        winningCard: firstWinnerCard
          ? { gridData: firstWinnerCard.gridData, cardNumber: firstWinnerCard.cardNumber }
          : null,
        drawnNumbers,
        lastDrawnNumber: drawnNumbers[drawnNumbers.length - 1]
      });
    }
  } catch (error: any) {
    if (error.code !== 'P2025') {
      console.error('Failed to process game finish:', error);
    }

    // If the round is still active the settlement did not happen. Put the grace
    // state back so the next loop iteration retries instead of silently
    // discarding legitimate BINGO calls.
    try {
      const current = await prisma.game.findUnique({
        where: { id: gameId },
        select: { status: true }
      });
      if (current?.status === 'ACTIVE' && grace) {
        gracePeriods.set(gameId, grace);
        if (wasActive) gameState.activeGameId = gameId;
        // Keep the current round alive; do not spawn a parallel waiting game.
        shouldSpawnNextGame = false;
      } else {
        cleanupGame(gameId);
      }
    } catch {
      // Leave state as-is; the loop will resync from the database.
    }
  } finally {
    gameState.isSpawningNewGame = true;
    setTimeout(() => {
      const next = shouldSpawnNextGame ? spawnNewWaitingGame() : Promise.resolve();
      next
        .catch((error) => console.error('Failed to spawn waiting game:', error))
        .finally(() => {
          gameState.isSpawningNewGame = false;
          endingGames.delete(gameId);
        });
    }, NEW_GAME_DELAY_MS);
  }
}

async function spawnNewWaitingGame() {
  // Idempotent: if a waiting game already exists (e.g. after a restart or a
  // double-finish race), adopt it instead of creating a duplicate round.
  const existing = await prisma.game.findFirst({
    where: { status: 'WAITING' },
    orderBy: { createdAt: 'desc' },
    select: { id: true, startTime: true }
  });
  if (existing) {
    gameState.waitingGameId = existing.id;
    gameState.waitingStartTime = existing.startTime;
    return;
  }

  const settings = await getSettings();
  const intervalSecs = settings?.gameIntervalSec ?? 120;
  const targetStart = new Date(Date.now() + intervalSecs * 1000);

  const newGame = await prisma.game.create({
    data: { status: 'WAITING', prizePool: 0, drawnNumbers: [], startTime: targetStart }
  });
  gameState.waitingGameId = newGame.id;
  gameState.waitingStartTime = targetStart;
  lastEmittedStartTime = targetStart.toISOString();

  io.emit('new_game_waiting', {
    gameId: newGame.id,
    startTime: targetStart.toISOString(),
    serverTime: Date.now()
  });
  console.log(`New WAITING game ${newGame.id} created, starts at ${targetStart.toISOString()}`);
}

let lastLeaderCheckTime = 0;
let lastEngineErrorLog = 0;
let cachedLeaderSettings: any = null;

async function engineLoop() {
  try {
    const now = new Date();

    // Leadership + settings refresh every 5 seconds.
    if (!cachedLeaderSettings || now.getTime() - lastLeaderCheckTime > 5000) {
      cachedLeaderSettings = await getSettings();
      lastLeaderCheckTime = now.getTime();

      if (cachedLeaderSettings) {
        const heartbeatAge = cachedLeaderSettings.engineHeartbeat
          ? now.getTime() - cachedLeaderSettings.engineHeartbeat.getTime()
          : Number.POSITIVE_INFINITY;
        const leaderIsDead =
          !cachedLeaderSettings.engineLeaderId ||
          !cachedLeaderSettings.engineHeartbeat ||
          heartbeatAge > LEADER_STALE_MS;

        if (cachedLeaderSettings.engineLeaderId === serverId) {
          await prisma.settings.update({
            where: { id: 'singleton' },
            data: { engineHeartbeat: now }
          });
          cachedLeaderSettings.engineHeartbeat = now;
        } else if (leaderIsDead) {
          await prisma.settings.update({
            where: { id: 'singleton' },
            data: { engineLeaderId: serverId, engineHeartbeat: now }
          });
          cachedLeaderSettings.engineLeaderId = serverId;
          cachedLeaderSettings.engineHeartbeat = now;
          console.log(`[Leader Election] Server ${serverId} claimed game engine leadership.`);
        }
      }

      if (cachedLeaderSettings?.engineLeaderId === serverId) {
        await maybeRunDailyAdvert(now);
      }
    }

    if (cachedLeaderSettings?.engineLeaderId !== serverId) {
      return;
    }

    if (!gameState.activeGameId && !gameState.waitingGameId) {
      await syncCacheFromDB();
    }

    if (gameState.activeGameId) {
      const activeGameId = gameState.activeGameId;
      const grace = gracePeriods.get(activeGameId);

      if (grace) {
        if (Date.now() >= grace.endTime) {
          await processGameFinish(activeGameId);
        }
        return;
      }

      const activeSettings = await getSettings();
      const drawIntervalMs = (activeSettings?.drawIntervalSec ?? 2) * 1000;

      if (Date.now() - gameState.lastDrawTime >= drawIntervalMs) {
        gameState.lastDrawTime = Date.now();
        await drawNumber(activeGameId);
      }
      return;
    }

    if (!gameState.waitingGameId) {
      if (!gameState.isSpawningNewGame) {
        await spawnNewWaitingGame();
      }
      return;
    }

    const waitingSettings = await getSettings();
    const intervalSecs = waitingSettings?.gameIntervalSec ?? 120;

    if (!gameState.waitingStartTime) {
      const targetStart = new Date(Date.now() + intervalSecs * 1000);
      await prisma.game.update({
        where: { id: gameState.waitingGameId },
        data: { startTime: targetStart }
      });
      gameState.waitingStartTime = targetStart;
      lastEmittedStartTime = targetStart.toISOString();
      io.emit('game_sync', {
        gameId: gameState.waitingGameId,
        startTime: targetStart.toISOString(),
        serverTime: Date.now()
      });
    }

    const startTimeIso = gameState.waitingStartTime!.toISOString();
    if (lastEmittedStartTime !== startTimeIso) {
      lastEmittedStartTime = startTimeIso;
      io.emit('game_sync', {
        gameId: gameState.waitingGameId,
        startTime: startTimeIso,
        serverTime: Date.now()
      });
    }

    const remainingMs = gameState.waitingStartTime!.getTime() - Date.now();

    if (remainingMs <= 0) {
      const [cardCount, joiners] = await Promise.all([
        prisma.card.count({ where: { gameId: gameState.waitingGameId } }),
        prisma.card.findMany({
          where: { gameId: gameState.waitingGameId },
          select: { userId: true },
          distinct: ['userId']
        })
      ]);
      const minPlayers = Math.max(1, Number(waitingSettings?.minPlayersToStart ?? 2));

      // A round only starts with real competition. When it cannot start, every
      // card is refunded automatically: no player pays for a round that never
      // ran, and nobody has to press a cancel button.
      if (cardCount === 0 || joiners.length < minPlayers) {
        const waitingId = gameState.waitingGameId;
        if (cardCount > 0 && waitingId) {
          try {
            const refund = await refundWaitingGame(waitingId);
            if (refund.users > 0) {
              invalidateSettingsCache();
              io.emit('cards_refunded', {
                gameId: waitingId,
                refund: refund.total,
                players: joiners.length,
                minPlayers
              });
              io.emit('prize_pool_updated', { gameId: waitingId, prizePool: 0 });
              io.emit('player_count_updated', { gameId: waitingId, playerCount: 0 });
            }
          } catch (error) {
            console.error('Auto refund failed:', error);
          }
        }

        const targetStart = new Date(Date.now() + intervalSecs * 1000);
        await prisma.game.update({
          where: { id: gameState.waitingGameId },
          data: { startTime: targetStart }
        });
        gameState.waitingStartTime = targetStart;
        lastEmittedStartTime = targetStart.toISOString();
        io.emit('game_sync', {
          gameId: gameState.waitingGameId,
          startTime: targetStart.toISOString(),
          serverTime: Date.now(),
          playersNeeded: Math.max(0, minPlayers - joiners.length)
        });
        return;
      }

      await prisma.game.update({
        where: { id: gameState.waitingGameId },
        data: { status: 'ACTIVE' }
      });
      gameState.activeGameId = gameState.waitingGameId;
      gameState.waitingGameId = null;
      gameState.waitingStartTime = null;
      lastEmittedStartTime = null;
      gameState.lastDrawTime = Date.now() - 10000;
      io.emit('game_started', { gameId: gameState.activeGameId });
    }
  } catch (error) {
    // Avoid flooding logs when the database is briefly unavailable (e.g. a
    // serverless Postgres waking up); the loop retries every 500 ms.
    const now = Date.now();
    if (now - lastEngineErrorLog > 30000) {
      lastEngineErrorLog = now;
      console.error('Engine loop error:', error);
    }
  }
}

async function maybeRunDailyAdvert(now: Date) {
  const settings = cachedLeaderSettings;
  if (!settings?.autoAdvertMessage || !settings?.autoAdvertTime) return;

  // Compare in UTC so the stored HH:MM and the stored date use the same clock.
  const nowStr = `${now.getUTCHours().toString().padStart(2, '0')}:${now
    .getUTCMinutes()
    .toString()
    .padStart(2, '0')}`;
  const todayStr = now.toISOString().split('T')[0];

  if (nowStr !== settings.autoAdvertTime || settings.lastAutoAdvertDate === todayStr) return;

  await prisma.settings.update({
    where: { id: 'singleton' },
    data: { lastAutoAdvertDate: todayStr }
  });
  settings.lastAutoAdvertDate = todayStr;

  import('../server')
    .then(({ bot }) => {
      if (!bot) return;
      prisma.user
        .findMany({ select: { telegramId: true } })
        .then((users) => {
          let successCount = 0;
          (async () => {
            for (const user of users) {
              try {
                const replyMarkup = promoKeyboard(DEFAULT_PROMO_BUTTON);
                const extra = replyMarkup ? { reply_markup: replyMarkup } : {};
                if (settings.autoAdvertVideoUrl) {
                  await bot.telegram.sendVideo(user.telegramId, settings.autoAdvertVideoUrl, {
                    caption: settings.autoAdvertMessage,
                    ...extra
                  });
                } else if (settings.autoAdvertImageUrl) {
                  await bot.telegram.sendPhoto(user.telegramId, settings.autoAdvertImageUrl, {
                    caption: settings.autoAdvertMessage,
                    ...extra
                  });
                } else {
                  await bot.telegram.sendMessage(user.telegramId, settings.autoAdvertMessage, extra);
                }
                successCount++;
                await new Promise((resolve) => setTimeout(resolve, 50));
              } catch {
                // Ignore individual failures (blocked bot, deleted account, ...).
              }
            }
            console.log(`[Auto Broadcast] Sent to ${successCount} users.`);
          })();
        });
    })
    .catch((error) => console.error('Auto broadcast failed:', error));
}

/**
 * Called once all 75 numbers are out. Instead of settling immediately (which
 * could discard a legitimate BINGO call arriving with the final number), open
 * the normal grace window. The engine loop settles it through processGameFinish.
 */
async function finishGameWithAllNumbers(gameId: string, _drawnNumbers: number[]) {
  if (endingGames.has(gameId)) return;
  if (gracePeriods.has(gameId)) return;

  gracePeriods.set(gameId, { endTime: Date.now() + GRACE_MS, winners: [] });
  console.log(`All 75 numbers drawn for game ${gameId}; final BINGO window opened.`);
}

async function drawNumber(gameId: string) {
  let drawnSet = drawnSets.get(gameId);
  if (!drawnSet) {
    const game = await prisma.game.findUnique({
      where: { id: gameId },
      select: { drawnNumbers: true, status: true }
    });
    if (!game || game.status !== 'ACTIVE') {
      gameState.activeGameId = null;
      drawnSets.delete(gameId);
      return;
    }
    drawnSet = new Set(game.drawnNumbers || []);
    drawnSets.set(gameId, drawnSet);
  }

  if (drawnSet.size >= 75) {
    await finishGameWithAllNumbers(gameId, Array.from(drawnSet));
    return;
  }

  const available: number[] = [];
  for (let number = 1; number <= 75; number++) {
    if (!drawnSet.has(number)) available.push(number);
  }
  const drawnNumber = available[Math.floor(Math.random() * available.length)]!;

  try {
    // Single atomic statement: append only if the game is still active and the
    // number has not been drawn. This removes the read-modify-write race.
    const rows = await prisma.$queryRaw<{ drawnNumbers: number[] }[]>`
      UPDATE "Game"
      SET "drawnNumbers" = array_append(
            COALESCE("drawnNumbers", ARRAY[]::INTEGER[]),
            ${drawnNumber}
          ),
          "updatedAt" = NOW()
      WHERE "id" = ${gameId}
        AND "status" = 'ACTIVE'::"GameStatus"
        AND NOT (${drawnNumber} = ANY(COALESCE("drawnNumbers", ARRAY[]::INTEGER[])))
      RETURNING "drawnNumbers"
    `;

    if (rows.length === 0) {
      // Another writer already drew it, or the game left ACTIVE.
      return;
    }

    drawnSet.add(drawnNumber);
    const calledCount = rows[0]!.drawnNumbers.length;

    io.emit('number_drawn', {
      gameId,
      number: drawnNumber,
      calledCount
    });

    // The round can end here without any phone calling BINGO.
    await checkServerBingo(gameId, rows[0]!.drawnNumbers);

    if (calledCount >= 75) {
      await finishGameWithAllNumbers(gameId, rows[0]!.drawnNumbers);
    }
  } catch (error: any) {
    if (error.code === 'P2025') {
      gameState.activeGameId = null;
    } else {
      throw error;
    }
  }
}

export async function createNewGame() {
  gameState.waitingGameId = null;
  gameState.activeGameId = null;
  gameState.waitingStartTime = null;
}

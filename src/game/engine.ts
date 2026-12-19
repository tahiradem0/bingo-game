import crypto from 'crypto';
import { prisma } from '../db';
import { io } from '../server';
import { checkBingo, splitNetPrize } from '../gameEngine';
import { refundWaitingGame } from './refund';
import { promoKeyboard, DEFAULT_PROMO_BUTTON } from '../bot/promo';
import { roomsOf, type GameRoom } from '../rooms';

const serverId = crypto.randomUUID();
const isProduction = process.env.NODE_ENV === 'production';

// Give production environments a head start to claim leadership.
const LEADER_STALE_MS = isProduction ? 15000 : 20000;
const LOOP_MS = 100;
// Kept short so a winner announcement (game_ended broadcast) reaches players
// immediately after the BINGO/grace window closes.
const GRACE_MS = 1000;
// Short so a newly waiting game becomes playable quickly.
const NEW_GAME_DELAY_MS = 1500;

let isEngineRunning = false;
// Last start time sent to clients, per room. Avoids re-sending the same sync.
const lastEmittedSyncKeys = new Map<string, string>();

type Winner = { userId: string; cardId: string; username: string };
type GraceState = { endTime: number; winners: Winner[] };

const gracePeriods = new Map<string, GraceState>();
const drawnSets = new Map<string, Set<number>>();
const endingGames = new Set<string>();
const gameBingoModes = new Map<string, 'AUTO' | 'MANUAL'>();
const lastManualClaimChecks = new Map<string, number>();

// Cards do not change once a round starts, so keep the grids in memory. This
// removes one database round trip from every draw, which is what made the
// called numbers pause when the database was slow.
type CachedCard = {
  id: string;
  userId: string;
  gridData: number[][];
  username: string;
};
const cardCache = new Map<string, CachedCard[]>();

export async function loadCardCache(gameId: string) {
  const cards = await prisma.card.findMany({
    where: { gameId, isDisqualified: false },
    select: {
      id: true,
      userId: true,
      gridData: true,
      user: { select: { username: true, firstName: true } }
    }
  });
  cardCache.set(
    gameId,
    cards.map((card) => ({
      id: card.id,
      userId: card.userId,
      gridData: card.gridData as number[][],
      username: card.user?.username || card.user?.firstName || 'A Player'
    }))
  );
}

export function invalidateCardCache(gameId?: string) {
  if (gameId) cardCache.delete(gameId);
  else cardCache.clear();
}

// Each stake room has at most one active round and one waiting round.
type WaitingRound = { gameId: string; startTime: Date | null; bingoMode: 'AUTO' | 'MANUAL' };
type ActiveRound = { gameId: string; roomId: string; lastDrawTime: number };
const activeGames = new Map<string, ActiveRound>(); // keyed by gameId
const waitingRounds = new Map<string, WaitingRound>(); // keyed by roomId
const spawningRooms = new Set<string>();
let lastCacheSyncAt = 0;

export const getEngineDebugState = () => ({
  serverId,
  isEngineRunning,
  activeGames: Array.from(activeGames.values()),
  waitingRounds: Array.from(waitingRounds.entries()),
  gracePeriods: Array.from(gracePeriods.entries()),
  trackedDraws: Array.from(drawnSets.entries()).map(([gameId, set]) => [gameId, set.size])
});

export async function startEngine() {
  if (isEngineRunning) return;
  isEngineRunning = true;
  console.log('Starting Game Engine loop...');
  // Ensure the singleton settings row exists on a fresh database.
  await getSettings().catch((error) => console.error('Failed to initialize settings:', error));
  await heartbeatTick();
  if (!heartbeatTimer) {
    heartbeatTimer = setInterval(() => {
      void heartbeatTick();
    }, HEARTBEAT_MS);
  }
  runLoop();
}

export function stopEngine() {
  isEngineRunning = false;
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
  console.log('Engine stopped cleanly.');
}

export function sendSyncToSocket(socket: any) {
  for (const round of activeGames.values()) {
    socket.emit('game_started', { gameId: round.gameId, roomId: round.roomId });
  }
  for (const [roomId, round] of waitingRounds.entries()) {
    if (!round.startTime) continue;
    socket.emit('game_sync', {
      gameId: round.gameId,
      roomId,
      startTime: round.startTime.toISOString(),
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

async function syncCacheFromDB(force = false) {
  if (!force && Date.now() - lastCacheSyncAt < 1000) return;
  lastCacheSyncAt = Date.now();
  const settings = await getSettings();
  const rooms = roomsOf(settings);
  const firstRoom = rooms[0];

  activeGames.clear();
  waitingRounds.clear();

  // Rounds created before rooms existed have no roomId. Put them in the first
  // room so players already waiting in them are not stranded.
  if (firstRoom) {
    await prisma.game
      .updateMany({
        where: { roomId: null, status: { in: ['WAITING', 'ACTIVE'] } },
        data: { roomId: firstRoom.id, cardPrice: Number(settings?.cardPrice ?? firstRoom.price) }
      })
      .catch(() => undefined);
  }

  const [actives, waitings] = await Promise.all([
    prisma.game.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, roomId: true, bingoMode: true, bingoClaimDeadline: true }
    }),
    prisma.game.findMany({
      where: { status: 'WAITING' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, roomId: true, startTime: true, bingoMode: true }
    })
  ]);

  for (const active of actives) {
    const roomId = active.roomId || firstRoom?.id || 'room-10';
    activeGames.set(active.id, { gameId: active.id, roomId, lastDrawTime: Date.now() - 10000 });
    gameBingoModes.set(active.id, active.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO');
    if (active.bingoClaimDeadline) {
      gracePeriods.set(active.id, { endTime: active.bingoClaimDeadline.getTime(), winners: [] });
    }
  }
  for (const waiting of waitings) {
    const roomId = waiting.roomId || firstRoom?.id || 'room-10';
    if (waitingRounds.has(roomId)) continue; // newest round wins
    waitingRounds.set(roomId, {
      gameId: waiting.id,
      startTime: waiting.startTime,
      bingoMode: waiting.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO'
    });
    gameBingoModes.set(waiting.id, waiting.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO');
  }
}

export function invalidateGameCache() {
  activeGames.clear();
  waitingRounds.clear();
  lastEmittedSyncKeys.clear();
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
  username: string,
  claimDeadline?: number
): Promise<{ success: boolean; reason?: string }> {
  if (!activeGames.has(gameId)) {
    await syncCacheFromDB(true);
  }
  if (!activeGames.has(gameId)) {
    return { success: false, reason: 'This round is not active anymore.' };
  }

  const now = Date.now();
  let grace = gracePeriods.get(gameId);
  if (!grace) {
    grace = { endTime: claimDeadline ?? now + GRACE_MS, winners: [] };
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
  if (gameBingoModes.get(gameId) === 'MANUAL') return;

  // Do not add winners after the grace window closed: settlement is running.
  const openGrace = gracePeriods.get(gameId);
  if (openGrace && Date.now() > openGrace.endTime) return;

  let cards = cardCache.get(gameId);
  if (!cards) {
    await loadCardCache(gameId);
    cards = cardCache.get(gameId) ?? [];
  }

  const winners: Winner[] = [];
  for (const card of cards) {
    if (winners.some((winner) => winner.userId === card.userId)) continue;
    if (!checkBingo(card.gridData, drawnNumbers)) continue;
    winners.push({ userId: card.userId, cardId: card.id, username: card.username });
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
  cardCache.delete(gameId);
  gameBingoModes.delete(gameId);
  lastManualClaimChecks.delete(gameId);
};

async function processGameFinish(gameId: string) {
  if (endingGames.has(gameId)) return;
  endingGames.add(gameId);

  const grace = gracePeriods.get(gameId);
  let winners = grace?.winners ? [...grace.winners] : [];
  const activeRound = activeGames.get(gameId);
  activeGames.delete(gameId);
  const wasActive = Boolean(activeRound);
  let roomId: string | null = activeRound?.roomId || null;
  let shouldSpawnNextGame = true;

  try {
    const finishedGame = await prisma.game.findUnique({
      where: { id: gameId },
      select: {
        id: true,
        drawnNumbers: true,
        prizePool: true,
        bingoMode: true,
        roomId: true,
        cardPrice: true
      }
    });
    if (!finishedGame) return;
    if (finishedGame.roomId) roomId = finishedGame.roomId;
    const drawnNumbers = finishedGame.drawnNumbers || [];
    if (finishedGame.bingoMode === 'MANUAL') {
      const claims = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ status: string }>>`
          SELECT "status"::text
          FROM "Game"
          WHERE "id" = ${gameId}
          FOR UPDATE
        `;
        if (locked[0]?.status !== 'ACTIVE') return [];
        return tx.card.findMany({
          where: { gameId, isWinner: true },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            userId: true,
            user: { select: { username: true, firstName: true } }
          }
        });
      });
      const seenUsers = new Set<string>();
      winners = claims
        .filter((claim) => {
          if (seenUsers.has(claim.userId)) return false;
          seenUsers.add(claim.userId);
          return true;
        })
        .map((claim) => ({
          userId: claim.userId,
          cardId: claim.id,
          username: claim.user?.username || claim.user?.firstName || 'A Player'
        }));
    }

    if (winners.length === 0) {
      const finished = await prisma.game.updateMany({
        where: { id: gameId, status: 'ACTIVE' },
        data: {
          status: 'FINISHED',
          endTime: new Date(),
          // Nobody won, so the house keeps the whole pot. Add it to the card
          // fees already taken for this round.
          platformFee: { increment: finishedGame.prizePool }
        }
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
        roomId,
        message: 'No BINGO this round. Try the next one!',
        winners: [],
        prize: 0,
        drawnNumbers,
        lastDrawnNumber: drawnNumbers[drawnNumbers.length - 1]
      });
    } else {
      const settings = await getSettings();
      const cardPrice = Number(finishedGame.cardPrice || settings?.cardPrice || 10);
      const wagerMultiplier = Math.max(0, Number(settings?.wagerMultiplier ?? 5));
      const capEnabled = Boolean(settings?.bonusWinCapEnabled);
      const winCap = Math.max(0, Number(settings?.bonusWinCap ?? 0));

      // The house fee was already taken from every card when it was bought,
      // so the whole prize pool now belongs to the winners.
      const payouts = splitNetPrize(finishedGame.prizePool, 0, winners.length);
      const splitPrize = payouts[0] ?? 0;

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
        const winnerPrizes: number[] = [];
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
          totalCredited += winAmount;
          winnerPrizes.push(winAmount);

          // Bonus play-through: only the bonus-funded share of a win is locked.
          const rollover = Math.round(winAmount * bonusRatio * wagerMultiplier * 100) / 100;

          await tx.card.update({
            where: { id: winner.cardId },
            data: { isWinner: true }
          });
          await tx.user.update({
            where: { id: winner.userId },
            data: {
              winningBalance: { increment: winAmount },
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
        }

        // Card fees are already saved on this round. Any part of the pot kept
        // by the bonus cap is added to them.
        const keptByCap = Math.max(0, Math.round((finishedGame.prizePool - totalCredited) * 100) / 100);

        await tx.game.update({
          where: { id: gameId },
          data: {
            platformFee: { increment: keptByCap },
            winnerPrizes
          }
        });
        return true;
      }, { maxWait: 20000, timeout: 30000 });

      if (!settled) {
        cleanupGame(gameId);
        return;
      }
      await incrementGamesPlayed(gameId);
      cleanupGame(gameId);

      const winnerNames = winners.map((winner) => winner.username).join(' & ');
      const splitText =
        winners.length > 1
          ? Math.min(...payouts) === Math.max(...payouts)
            ? `(Split pot! ${splitPrize.toFixed(2)} ETB each)`
            : `(Split pot! ${Math.min(...payouts).toFixed(2)}-${Math.max(...payouts).toFixed(2)} ETB each)`
          : `${splitPrize.toFixed(2)} ETB!`;
      const firstWinnerCard = await prisma.card.findUnique({ where: { id: winners[0]!.cardId } });

      io.emit('winner_ticker', {
        winners: winners.map((winner) => winner.username),
        prize: splitPrize,
        endedAt: new Date().toISOString()
      });

      io.emit('game_ended', {
        gameId,
        roomId,
        winners: winners.map((winner) => winner.username),
        winnerIds: winners.map((winner) => winner.userId),
        prize: splitPrize,
        message: `BINGO! ${winnerNames} won ${splitText}`,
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
        if (wasActive && activeRound) activeGames.set(gameId, activeRound);
        // Keep the current round alive; do not spawn a parallel waiting game.
        shouldSpawnNextGame = false;
      } else {
        cleanupGame(gameId);
      }
    } catch {
      // Leave state as-is; the loop will resync from the database.
    }
  } finally {
    const finishRoomId = roomId;
    setTimeout(() => {
      const next =
        shouldSpawnNextGame && finishRoomId && !spawningRooms.has(finishRoomId)
          ? (async () => {
              spawningRooms.add(finishRoomId);
              try {
                await spawnNewWaitingGame(finishRoomId);
              } finally {
                spawningRooms.delete(finishRoomId);
              }
            })()
          : Promise.resolve();
      next
        .catch((error) => console.error('Failed to spawn waiting game:', error))
        .finally(() => {
          endingGames.delete(gameId);
        });
    }, NEW_GAME_DELAY_MS);
  }
}

async function spawnNewWaitingGame(roomId: string) {
  const settings = await getSettings();
  const rooms = roomsOf(settings);
  const room = rooms.find((item) => item.id === roomId);
  // The room was removed by the admin; do not open new rounds for it.
  if (!room) return;

  // Idempotent: if a waiting game already exists (e.g. after a restart or a
  // double-finish race), adopt it instead of creating a duplicate round.
  const existing = await prisma.game.findFirst({
    where: { status: 'WAITING', roomId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, startTime: true, bingoMode: true }
  });
  if (existing) {
    waitingRounds.set(roomId, {
      gameId: existing.id,
      startTime: existing.startTime,
      bingoMode: existing.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO'
    });
    gameBingoModes.set(existing.id, existing.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO');
    return;
  }

  const intervalSecs = settings?.gameIntervalSec ?? 120;
  const targetStart = new Date(Date.now() + intervalSecs * 1000);
  const bingoMode = settings?.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO';

  const newGame = await prisma.game.create({
    data: {
      status: 'WAITING',
      roomId,
      cardPrice: room.price,
      bingoMode,
      prizePool: 0,
      drawnNumbers: [],
      startTime: targetStart
    }
  });
  const mode = newGame.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO';
  gameBingoModes.set(newGame.id, mode);
  waitingRounds.set(roomId, { gameId: newGame.id, startTime: targetStart, bingoMode: mode });
  lastEmittedSyncKeys.set(roomId, `${newGame.id}:${targetStart.toISOString()}`);

  io.emit('new_game_waiting', {
    gameId: newGame.id,
    roomId,
    bingoMode: newGame.bingoMode,
    startTime: targetStart.toISOString(),
    serverTime: Date.now()
  });
  console.log(
    `New WAITING game ${newGame.id} for room ${roomId} created, starts at ${targetStart.toISOString()}`
  );
}

let lastEngineErrorLog = 0;
let cachedLeaderSettings: any = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
const HEARTBEAT_MS = 5000;

// Leadership, heartbeat and daily adverts run on their own timer. They must
// never hold up a draw: a slow write here used to pause the called numbers.
async function heartbeatTick() {
  try {
    const now = new Date();
    const settings = await getSettings();
    if (!settings) return;
    cachedLeaderSettings = settings;

    const heartbeatAge = settings.engineHeartbeat
      ? now.getTime() - new Date(settings.engineHeartbeat).getTime()
      : Number.POSITIVE_INFINITY;
    const leaderIsDead =
      !settings.engineLeaderId || !settings.engineHeartbeat || heartbeatAge > LEADER_STALE_MS;

    if (settings.engineLeaderId === serverId) {
      await prisma.settings.update({
        where: { id: 'singleton' },
        data: { engineHeartbeat: now }
      });
      settings.engineHeartbeat = now;
    } else if (leaderIsDead) {
      await prisma.settings.update({
        where: { id: 'singleton' },
        data: { engineLeaderId: serverId, engineHeartbeat: now }
      });
      settings.engineLeaderId = serverId;
      settings.engineHeartbeat = now;
      console.log(`[Leader Election] Server ${serverId} claimed game engine leadership.`);
    }

    if (settings.engineLeaderId === serverId) {
      await maybeRunDailyAdvert(now);
    }
  } catch (error) {
    const now = Date.now();
    if (now - lastEngineErrorLog > 30000) {
      lastEngineErrorLog = now;
      console.error('Heartbeat error:', error);
    }
  }
}

async function engineLoop() {
  try {
    if (!cachedLeaderSettings || cachedLeaderSettings.engineLeaderId !== serverId) {
      return;
    }

    if (activeGames.size === 0 && waitingRounds.size === 0) {
      await syncCacheFromDB();
    }

    const settings = await getSettings();
    const rooms = roomsOf(settings);
    const roomIds = new Set(rooms.map((room) => room.id));

    // Forget rounds that belong to a room the admin removed.
    for (const [roomId, round] of waitingRounds) {
      if (!roomIds.has(roomId)) {
        waitingRounds.delete(roomId);
        gameBingoModes.delete(round.gameId);
        lastEmittedSyncKeys.delete(roomId);
      }
    }
    for (const [gameId, round] of activeGames) {
      if (!roomIds.has(round.roomId)) activeGames.delete(gameId);
    }

    for (const room of rooms) {
      await runRoomTick(room, settings);
    }
  } catch (error) {
    // Avoid flooding logs when the database is briefly unavailable (e.g. a
    // serverless Postgres waking up); the loop retries every 100 ms.
    const now = Date.now();
    if (now - lastEngineErrorLog > 30000) {
      lastEngineErrorLog = now;
      console.error('Engine loop error:', error);
    }
  }
}

async function runRoomTick(room: GameRoom, settings: any) {
  let activeRound: ActiveRound | undefined;
  for (const round of activeGames.values()) {
    if (round.roomId === room.id) {
      activeRound = round;
      break;
    }
  }

  if (activeRound) {
    const activeGameId = activeRound.gameId;
    const grace = gracePeriods.get(activeGameId);

    if (!grace && gameBingoModes.get(activeGameId) === 'MANUAL') {
      const now = Date.now();
      const lastCheck = lastManualClaimChecks.get(activeGameId) ?? 0;
      if (now - lastCheck >= 250) {
        lastManualClaimChecks.set(activeGameId, now);
        const current = await prisma.game.findUnique({
          where: { id: activeGameId },
          select: { bingoClaimDeadline: true }
        });
        if (current?.bingoClaimDeadline) {
          gracePeriods.set(activeGameId, {
            endTime: current.bingoClaimDeadline.getTime(),
            winners: []
          });
        }
      }
    }

    const activeGrace = gracePeriods.get(activeGameId);
    if (activeGrace) {
      if (Date.now() >= activeGrace.endTime) {
        await processGameFinish(activeGameId);
      }
      return;
    }

    const drawIntervalMs = (settings?.drawIntervalSec ?? 2) * 1000;
    if (Date.now() - activeRound.lastDrawTime >= drawIntervalMs) {
      activeRound.lastDrawTime = Date.now();
      await drawNumber(activeGameId);
    }
    return;
  }

  let waiting = waitingRounds.get(room.id);
  if (!waiting) {
    if (spawningRooms.has(room.id)) return;
    spawningRooms.add(room.id);
    try {
      await spawnNewWaitingGame(room.id);
    } finally {
      spawningRooms.delete(room.id);
    }
    return;
  }

  const intervalSecs = settings?.gameIntervalSec ?? 120;

  if (!waiting.startTime) {
    const targetStart = new Date(Date.now() + intervalSecs * 1000);
    await prisma.game.update({
      where: { id: waiting.gameId },
      data: { startTime: targetStart }
    });
    waiting.startTime = targetStart;
    lastEmittedSyncKeys.set(room.id, `${waiting.gameId}:${targetStart.toISOString()}`);
    io.emit('game_sync', {
      gameId: waiting.gameId,
      roomId: room.id,
      startTime: targetStart.toISOString(),
      serverTime: Date.now()
    });
  }

  const startTimeIso = waiting.startTime!.toISOString();
  const syncKey = `${waiting.gameId}:${startTimeIso}`;
  if (lastEmittedSyncKeys.get(room.id) !== syncKey) {
    lastEmittedSyncKeys.set(room.id, syncKey);
    io.emit('game_sync', {
      gameId: waiting.gameId,
      roomId: room.id,
      startTime: startTimeIso,
      serverTime: Date.now()
    });
  }

  const remainingMs = waiting.startTime!.getTime() - Date.now();

  if (remainingMs <= 0) {
    const waitingId = waiting.gameId;
    const [cardCount, joiners] = await Promise.all([
      prisma.card.count({ where: { gameId: waitingId } }),
      prisma.card.findMany({
        where: { gameId: waitingId },
        select: { userId: true },
        distinct: ['userId']
      })
    ]);
    const minPlayers = Math.max(1, Number(settings?.minPlayersToStart ?? 2));

    // A round only starts with real competition. When it cannot start, every
    // card is refunded automatically: no player pays for a round that never
    // ran, and nobody has to press a cancel button.
    if (cardCount === 0 || joiners.length < minPlayers) {
      if (cardCount > 0) {
        try {
          const refund = await refundWaitingGame(waitingId);
          if (refund.users > 0) {
            invalidateSettingsCache();
            io.emit('cards_refunded', {
              gameId: waitingId,
              roomId: room.id,
              refund: refund.total,
              players: joiners.length,
              minPlayers
            });
            io.emit('prize_pool_updated', { gameId: waitingId, roomId: room.id, prizePool: 0 });
            io.emit('player_count_updated', { gameId: waitingId, roomId: room.id, playerCount: 0 });
          }
        } catch (error) {
          console.error('Auto refund failed:', error);
        }
      }

      const targetStart = new Date(Date.now() + intervalSecs * 1000);
      await prisma.game.update({
        where: { id: waitingId },
        data: { startTime: targetStart }
      });
      waiting.startTime = targetStart;
      lastEmittedSyncKeys.set(room.id, `${waitingId}:${targetStart.toISOString()}`);
      io.emit('game_sync', {
        gameId: waitingId,
        roomId: room.id,
        startTime: targetStart.toISOString(),
        serverTime: Date.now(),
        playersNeeded: Math.max(0, minPlayers - joiners.length)
      });
      return;
    }

    const activatedGame = await prisma.game.update({
      where: { id: waitingId },
      data: { status: 'ACTIVE' },
      select: { bingoMode: true }
    });
    gameBingoModes.set(waitingId, activatedGame.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO');
    // Load the round cards once, so the draw loop needs no card query.
    await loadCardCache(waitingId).catch((error) =>
      console.error('Failed to cache round cards:', error)
    );
    waitingRounds.delete(room.id);
    lastEmittedSyncKeys.delete(room.id);
    activeGames.set(waitingId, {
      gameId: waitingId,
      roomId: room.id,
      lastDrawTime: Date.now() - 10000
    });
    io.emit('game_started', {
      gameId: waitingId,
      roomId: room.id,
      bingoMode: activatedGame.bingoMode
    });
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
                const replyMarkup = promoKeyboard(DEFAULT_PROMO_BUTTON, user.telegramId);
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

  let deadline = Date.now() + GRACE_MS;
  if (gameBingoModes.get(gameId) === 'MANUAL') {
    await prisma.game.updateMany({
      where: { id: gameId, status: 'ACTIVE', bingoClaimDeadline: null },
      data: { bingoClaimDeadline: new Date(deadline) }
    });
    const game = await prisma.game.findUnique({
      where: { id: gameId },
      select: { bingoClaimDeadline: true }
    });
    if (game?.bingoClaimDeadline) deadline = game.bingoClaimDeadline.getTime();
  }
  gracePeriods.set(gameId, { endTime: deadline, winners: [] });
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
      activeGames.delete(gameId);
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
      activeGames.delete(gameId);
    } else {
      throw error;
    }
  }
}

export async function createNewGame() {
  activeGames.clear();
  waitingRounds.clear();
  lastEmittedSyncKeys.clear();
}

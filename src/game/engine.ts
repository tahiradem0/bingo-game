import { prisma } from '../db';
import { io } from '../server';
import crypto from 'crypto';

const serverId = crypto.randomUUID();
// Give production environments a 5-second head start to claim leadership
const isProduction = process.env.NODE_ENV === 'production';

const DRAW_INTERVAL_MS = 1000;

let isEngineRunning = false;

export const gameState = {
  activeGameId: null as string | null,
  waitingGameId: null as string | null,
  waitingStartTime: null as Date | null,
  lastDrawTime: 0,
  finishingEndTime: 0, // 3-second grace period timer
  pendingWinners: [] as { userId: string, cardId: string, username: string }[]
};

export async function startEngine() {
  if (isEngineRunning) return;
  isEngineRunning = true;
  console.log('Starting Game Engine loop (Grace Period Mode)...');
  runLoop();
}

async function runLoop() {
  if (!isEngineRunning) return;
  await engineLoop();
  setTimeout(runLoop, 1000); 
}

let cachedSettings: any = null;
let lastSettingsFetch = 0;

export async function getSettings() {
  const now = Date.now();
  if (!cachedSettings || now - lastSettingsFetch > 60000) {
    cachedSettings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
    lastSettingsFetch = now;
  }
  return cachedSettings;
}

async function syncCacheFromDB() {
  const games = await prisma.game.findMany({
    where: { status: { in: ['ACTIVE', 'WAITING'] } },
    orderBy: { createdAt: 'desc' }
  });
  const active = games.find(g => g.status === 'ACTIVE');
  const waiting = games.find(g => g.status === 'WAITING');
  gameState.activeGameId = active ? active.id : null;
  gameState.waitingGameId = waiting ? waiting.id : null;
  gameState.waitingStartTime = waiting?.startTime || null;
}

export function invalidateGameCache() {
   gameState.activeGameId = null;
   gameState.waitingGameId = null;
}

export function registerBingoCall(gameId: string, userId: string, cardId: string, username: string): { success: boolean, reason?: string } {
   if (gameState.activeGameId !== gameId) {
      return { success: false, reason: 'Game engine is currently synchronizing or this game is no longer active. Please try again in a few seconds.' };
   }
   
   if (gameState.finishingEndTime === 0) {
      gameState.finishingEndTime = Date.now() + 3000; // 3-second grace window
      console.log(`Grace period started for game ${gameId}! 3 seconds remaining...`);
   }
   
   if (Date.now() <= gameState.finishingEndTime) {
      if (!gameState.pendingWinners.find(w => w.userId === userId)) {
         gameState.pendingWinners.push({ userId, cardId, username });
         console.log(`Registered Bingo for ${username} in grace period.`);
      }
      return { success: true };
   }
   return { success: false, reason: 'Too late! The grace period for this round has already closed!' };
}

async function processGameFinish(gameId: string) {
   const winners = [...gameState.pendingWinners];
   gameState.finishingEndTime = 0;
   gameState.pendingWinners = [];
   gameState.activeGameId = null; 

   if (winners.length === 0) return; 

   try {
     const game = await prisma.game.findUnique({ where: { id: gameId }});
     if (!game || game.status !== 'ACTIVE') return;

     const settings = await getSettings();
     const feePct = settings?.platformFeePct || 10;
     const platformFee = game.prizePool * (feePct / 100);
     const netPrize = game.prizePool - platformFee;
     const splitPrize = netPrize / winners.length;

     const transactionOps: any[] = [];
     
     transactionOps.push(prisma.game.update({
         where: { id: game.id, status: 'ACTIVE' },
         data: { status: 'FINISHED', endTime: new Date(), winnerIds: winners.map(w => w.userId) }
     }));

     for (const winner of winners) {
        transactionOps.push(prisma.card.update({
           where: { id: winner.cardId },
           data: { isWinner: true }
        }));
        transactionOps.push(prisma.user.update({
           where: { id: winner.userId },
           data: { winningBalance: { increment: splitPrize } }
        }));
        transactionOps.push(prisma.transaction.create({
           data: {
             userId: winner.userId,
             amount: splitPrize,
             type: 'WINNING',
             status: 'COMPLETED',
             reference: `WIN-${game.id.substring(0,8)}-${winner.userId.substring(0,4)}`
           }
        }));
     }

     await prisma.$transaction(transactionOps);

     const winnerNames = winners.map(w => w.username).join(' & ');
     const splitText = winners.length > 1 ? `(Split Pot! ${splitPrize.toFixed(2)} ETB each)` : `${splitPrize.toFixed(2)} ETB!`;
     
     // Fetch the first winner's card to display it in the celebration UI
     const firstWinnerCard = winners.length > 0 && winners[0]?.cardId ? await prisma.card.findUnique({ where: { id: winners[0].cardId } }) : null;
     
     io.emit('game_ended', {
        gameId: game.id,
        winners: winners.map(w => w.username),
        prize: splitPrize,
        message: `BINGO! ${winnerNames} won ${splitText}`,
        winningCard: firstWinnerCard ? {
          gridData: firstWinnerCard.gridData,
          cardNumber: firstWinnerCard.cardNumber
        } : null,
        drawnNumbers: game.drawnNumbers,
        lastDrawnNumber: game.drawnNumbers[game.drawnNumbers.length - 1]
     });

   } catch (err: any) {
     if (err.code === 'P2025') {
       console.log(`Game ${gameId} already finished.`);
     } else {
       console.error('Failed to process game finish:', err);
     }
   }
}

async function engineLoop() {
  try {
    // Read directly from DB to avoid 60-second cache stale data
    const leaderSettings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
    if (leaderSettings) {
      const now = new Date();
      // If we are NOT the leader, check if the leader has died (no heartbeat for 15s)
      // Production instances claim immediately if free. Dev instances wait an extra 5s to let Prod claim it first.
      const lockTimeout = isProduction ? 15000 : 20000; 
      
      const leaderIsDead = !leaderSettings.engineLeaderId || !leaderSettings.engineHeartbeat || (now.getTime() - leaderSettings.engineHeartbeat.getTime() > lockTimeout);
      
      if (leaderSettings.engineLeaderId === serverId) {
        // We are the leader, keep heartbeat alive
        await prisma.settings.update({ where: { id: 'singleton' }, data: { engineHeartbeat: now } });
      } else if (leaderIsDead) {
        // Claim leadership
        await prisma.settings.update({ where: { id: 'singleton' }, data: { engineLeaderId: serverId, engineHeartbeat: now } });
        console.log(`[Leader Election] Server ${serverId} claimed game engine leadership!`);
      } else {
        // We are not the leader, do absolutely nothing!
        return;
      }
    }
    if (!gameState.activeGameId && !gameState.waitingGameId) {
       await syncCacheFromDB();
    }

    if (gameState.activeGameId) {
      const now = Date.now();
      
      // GRACE PERIOD LOGIC
      if (gameState.finishingEndTime > 0) {
         if (now >= gameState.finishingEndTime) {
            await processGameFinish(gameState.activeGameId);
         }
         return; // Stop here, no more drawing!
      }

      const activeSettings = await getSettings();
      const drawIntervalMs = (activeSettings?.drawIntervalSec || 2) * 1000;

      if (now - gameState.lastDrawTime >= drawIntervalMs) {
        gameState.lastDrawTime = now;
        await drawNumber(gameState.activeGameId);
      }
      return; 
    }

    if (!gameState.waitingGameId) {
      const newGame = await prisma.game.create({
        data: { status: 'WAITING', prizePool: 0, drawnNumbers: [] }
      });
      gameState.waitingGameId = newGame.id;
      gameState.waitingStartTime = null;
      io.emit('new_game_waiting');
    }

    const waitingSettings = await getSettings();
    const intervalSecs = waitingSettings?.gameIntervalSec ?? 120; // Exact time requested by admin

    if (!gameState.waitingStartTime) {
      const targetStart = new Date(Date.now() + intervalSecs * 1000);
      await prisma.game.update({
        where: { id: gameState.waitingGameId! },
        data: { startTime: targetStart }
      });
      gameState.waitingStartTime = targetStart;
      io.emit('game_sync', { gameId: gameState.waitingGameId, startTime: targetStart.toISOString() });
    }

    const remainingMs = gameState.waitingStartTime!.getTime() - Date.now();
    io.emit('game_sync', { gameId: gameState.waitingGameId, startTime: gameState.waitingStartTime.toISOString(), serverTime: Date.now() });

    if (remainingMs <= 0) {
      const cardCount = await prisma.card.count({ where: { gameId: gameState.waitingGameId! } });
      if (cardCount === 0) {
        const targetStart = new Date(Date.now() + intervalSecs * 1000);
        await prisma.game.update({
          where: { id: gameState.waitingGameId! },
          data: { startTime: targetStart }
        });
        gameState.waitingStartTime = targetStart;
        io.emit('game_sync', { gameId: gameState.waitingGameId, startTime: targetStart.toISOString(), serverTime: Date.now() });
        return;
      }
      await prisma.game.update({
        where: { id: gameState.waitingGameId! },
        data: { status: 'ACTIVE' }
      });
      gameState.activeGameId = gameState.waitingGameId;
      gameState.waitingGameId = null;
      gameState.lastDrawTime = Date.now();
      io.emit('game_started', { gameId: gameState.activeGameId });
    }
  } catch (err) {
    console.error('Engine Loop Error:', err);
  }
}

async function drawNumber(gameId: string) {
  const freshGame = await prisma.game.findUnique({ where: { id: gameId } });
  if (!freshGame || freshGame.status !== 'ACTIVE') {
    gameState.activeGameId = null;
    return;
  }
  const availableNumbers = Array.from({ length: 75 }, (_, i) => i + 1).filter(n => !freshGame.drawnNumbers.includes(n));
  if (availableNumbers.length === 0) {
    await prisma.game.update({
      where: { id: freshGame.id },
      data: { status: 'FINISHED', endTime: new Date() }
    });
    gameState.activeGameId = null;
    io.emit('game_ended', { gameId: freshGame.id, message: 'No more numbers to draw!' });
    return;
  }
  const randomIndex = Math.floor(Math.random() * availableNumbers.length);
  const drawnNumber = availableNumbers[randomIndex]!;
  const newDrawnNumbers = [...freshGame.drawnNumbers, drawnNumber];
  try {
    await prisma.game.update({
      where: { id: freshGame.id, status: 'ACTIVE' },
      data: { drawnNumbers: newDrawnNumbers }
    });
    io.emit('number_drawn', { 
      gameId: freshGame.id, 
      number: drawnNumber, 
      drawnNumbers: newDrawnNumbers,
      calledCount: newDrawnNumbers.length 
    });
  } catch (err: any) {
    if (err.code === 'P2025') {
      gameState.activeGameId = null;
    } else {
      throw err;
    }
  }
}

export async function createNewGame() {
  gameState.waitingGameId = null;
  gameState.activeGameId = null;
}

import { prisma } from '../db';
import { io } from '../server';

const DRAW_INTERVAL_MS = 2000;
let engineInterval: NodeJS.Timeout | null = null;
let lastDrawTime = 0;

let isEngineRunning = false;

export async function startEngine() {
  if (isEngineRunning) return;
  isEngineRunning = true;
  console.log('Starting Game Engine loop...');
  runLoop();
}

let engineLoopDelay = 1000; // Dynamically adjusted: 1s during active game, 3s when idle

async function runLoop() {
  if (!isEngineRunning) return;
  await engineLoop();
  setTimeout(runLoop, engineLoopDelay);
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

async function engineLoop() {
  try {
    // Fetch both ACTIVE and WAITING games in a single query to reduce remote DB round trips
    const games = await prisma.game.findMany({
      where: { status: { in: ['ACTIVE', 'WAITING'] } },
      orderBy: { createdAt: 'desc' }
    });

    const activeGame = games.find(g => g.status === 'ACTIVE');
    let waitingGame = games.find(g => g.status === 'WAITING');

    if (activeGame) {
      // Fast tick during active game for responsive number drawing
      engineLoopDelay = 1000;
      const now = Date.now();
      if (now - lastDrawTime >= DRAW_INTERVAL_MS) {
        lastDrawTime = now;
        await drawNumber(activeGame);
      }
      return; // While game is active, don't handle WAITING countdowns
    }

    // Slow tick when just waiting — reduces DB pressure on Neon free tier
    engineLoopDelay = 3000;

    if (!waitingGame) {
      waitingGame = await prisma.game.create({
        data: {
          status: 'WAITING',
          prizePool: 0,
          drawnNumbers: []
        }
      });
      io.emit('new_game_waiting');
    }

    const settings = await getSettings();
    // Enforce a minimum of 30 seconds so the timer never gets stuck at 0
    const intervalSecs = Math.max(30, settings?.gameIntervalSec || 120);

    if (!waitingGame.startTime) {
      // Set the target start time
      const targetStart = new Date(Date.now() + intervalSecs * 1000);
      waitingGame = await prisma.game.update({
        where: { id: waitingGame.id },
        data: { startTime: targetStart }
      });
    }

    const remainingMs = waitingGame.startTime!.getTime() - Date.now();
    const remainingSeconds = Math.max(0, Math.ceil(remainingMs / 1000));

    io.emit('game_countdown', { gameId: waitingGame.id, remainingSeconds });

    if (remainingSeconds <= 0) {
      // Check if anyone bought a card
      const cardCount = await prisma.card.count({ where: { gameId: waitingGame.id } });
      if (cardCount === 0) {
        // Reset the timer for the same game instead of skipping it to prevent jarring UI reloads
        const targetStart = new Date(Date.now() + intervalSecs * 1000);
        await prisma.game.update({
          where: { id: waitingGame.id },
          data: { startTime: targetStart }
        });
        console.log(`Game ${waitingGame.id} timer reset (0 players). Waiting for players...`);
        return;
      }

      // Start the game!
      await prisma.game.update({
        where: { id: waitingGame.id },
        data: { status: 'ACTIVE' }
      });
      lastDrawTime = Date.now(); // Reset draw timer
      io.emit('game_started', { gameId: waitingGame.id });
      console.log(`Game ${waitingGame.id} has started!`);
    }

  } catch (err) {
    console.error('Engine Loop Error:', err);
  }
}

async function drawNumber(game: any) {
  // Re-fetch the latest game data from DB to prevent stale drawnNumbers race condition
  const freshGame = await prisma.game.findUnique({ where: { id: game.id } });
  if (!freshGame || freshGame.status !== 'ACTIVE') {
    // Game was finished by a BINGO call between ticks — stop drawing
    return;
  }

  const availableNumbers = Array.from({ length: 75 }, (_, i) => i + 1).filter(n => !freshGame.drawnNumbers.includes(n));
  
  if (availableNumbers.length === 0) {
    // End game if all numbers drawn
    await prisma.game.update({
      where: { id: freshGame.id },
      data: { status: 'FINISHED', endTime: new Date() }
    });
    io.emit('game_ended', { gameId: freshGame.id, message: 'No more numbers to draw!' });
    return;
  }

  const randomIndex = Math.floor(Math.random() * availableNumbers.length);
  const drawnNumber = availableNumbers[randomIndex]!;
  const newDrawnNumbers: number[] = [...freshGame.drawnNumbers, drawnNumber];

  // Use update (not updateMany) so it throws P2025 if the game was finished concurrently
  try {
    await prisma.game.update({
      where: { id: freshGame.id, status: 'ACTIVE' as any },
      data: { drawnNumbers: newDrawnNumbers }
    });
    io.emit('number_drawn', { gameId: freshGame.id, number: drawnNumber, drawnNumbers: newDrawnNumbers });
    console.log(`Drew number: ${drawnNumber} for game ${freshGame.id}`);
  } catch (err: any) {
    if (err.code === 'P2025') {
      // Game was finished between our fetch and update — safe to ignore
      console.log(`Game ${freshGame.id} ended while drawing — skipping.`);
    } else {
      throw err;
    }
  }
}

export async function createNewGame() {
  // Can be called to force spawn a waiting game immediately
  const existing = await prisma.game.findFirst({ where: { status: 'WAITING' } });
  if (!existing) {
    await prisma.game.create({ data: { status: 'WAITING' } });
  }
}

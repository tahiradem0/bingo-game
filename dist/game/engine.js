"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getEngineDebugState = exports.gameState = void 0;
exports.startEngine = startEngine;
exports.stopEngine = stopEngine;
exports.sendSyncToSocket = sendSyncToSocket;
exports.getSettings = getSettings;
exports.invalidateGameCache = invalidateGameCache;
exports.registerBingoCall = registerBingoCall;
exports.createNewGame = createNewGame;
const db_1 = require("../db");
const server_1 = require("../server");
const crypto_1 = __importDefault(require("crypto"));
const serverId = crypto_1.default.randomUUID();
// Give production environments a 5-second head start to claim leadership
const isProduction = process.env.NODE_ENV === 'production';
const DRAW_INTERVAL_MS = 1000;
let lastEmittedStartTime = null; // Track to avoid spamming game_sync
let isEngineRunning = false;
exports.gameState = {
    activeGameId: null,
    waitingGameId: null,
    waitingStartTime: null,
    lastDrawTime: 0,
    finishingEndTime: 0, // 3-second grace period timer
    pendingWinners: [],
    isSpawningNewGame: false
};
const getEngineDebugState = () => ({
    serverId,
    isEngineRunning,
    gameState: exports.gameState,
    lastEmittedStartTime
});
exports.getEngineDebugState = getEngineDebugState;
async function startEngine() {
    if (isEngineRunning)
        return;
    isEngineRunning = true;
    console.log('Starting Game Engine loop (Grace Period Mode)...');
    runLoop();
}
function stopEngine() {
    isEngineRunning = false;
    console.log('Engine stopped cleanly.');
}
function sendSyncToSocket(socket) {
    if (exports.gameState.activeGameId) {
        socket.emit('game_started', { gameId: exports.gameState.activeGameId });
    }
    else if (exports.gameState.waitingGameId && exports.gameState.waitingStartTime) {
        socket.emit('game_sync', { gameId: exports.gameState.waitingGameId, startTime: exports.gameState.waitingStartTime.toISOString(), serverTime: Date.now() });
    }
}
async function runLoop() {
    if (!isEngineRunning)
        return;
    await engineLoop();
    setTimeout(runLoop, 500);
}
let cachedSettings = null;
let lastSettingsFetch = 0;
async function getSettings() {
    const now = Date.now();
    if (!cachedSettings || now - lastSettingsFetch > 60000) {
        cachedSettings = await db_1.prisma.settings.findUnique({ where: { id: 'singleton' } });
        lastSettingsFetch = now;
    }
    return cachedSettings;
}
async function syncCacheFromDB() {
    const games = await db_1.prisma.game.findMany({
        where: { status: { in: ['ACTIVE', 'WAITING'] } },
        orderBy: { createdAt: 'desc' }
    });
    const active = games.find(g => g.status === 'ACTIVE');
    const waiting = games.find(g => g.status === 'WAITING');
    exports.gameState.activeGameId = active ? active.id : null;
    exports.gameState.waitingGameId = waiting ? waiting.id : null;
    exports.gameState.waitingStartTime = waiting?.startTime || null;
}
function invalidateGameCache() {
    exports.gameState.activeGameId = null;
    exports.gameState.waitingGameId = null;
}
async function registerBingoCall(gameId, userId, cardId, username) {
    if (exports.gameState.activeGameId !== gameId) {
        await syncCacheFromDB();
        if (exports.gameState.activeGameId !== gameId) {
            console.warn(`[Engine] Forcing activeGameId to ${gameId} to accept BINGO call!`);
            exports.gameState.activeGameId = gameId; // Force it to accept
        }
    }
    if (exports.gameState.finishingEndTime === 0) {
        exports.gameState.finishingEndTime = Date.now() + 3000; // 3-second grace window
        console.log(`Grace period started for game ${gameId}! 3 seconds remaining...`);
    }
    if (Date.now() <= exports.gameState.finishingEndTime) {
        if (!exports.gameState.pendingWinners.find(w => w.userId === userId)) {
            exports.gameState.pendingWinners.push({ userId, cardId, username });
            console.log(`Registered Bingo for ${username} in grace period.`);
        }
        return { success: true };
    }
    return { success: false, reason: 'Too late! The grace period for this round has already closed!' };
}
async function processGameFinish(gameId) {
    const winners = [...exports.gameState.pendingWinners];
    exports.gameState.finishingEndTime = 0;
    exports.gameState.pendingWinners = [];
    exports.gameState.activeGameId = null;
    if (winners.length === 0) {
        // No winners registered — just end the game and start a new one
        try {
            await db_1.prisma.game.update({
                where: { id: gameId, status: 'ACTIVE' },
                data: { status: 'FINISHED', endTime: new Date() }
            });
        }
        catch (e) { /* already finished */ }
        exports.gameState.isSpawningNewGame = true;
        setTimeout(() => {
            spawnNewWaitingGame().finally(() => { exports.gameState.isSpawningNewGame = false; });
        }, 7000);
        return;
    }
    try {
        const game = await db_1.prisma.game.findUnique({ where: { id: gameId } });
        if (!game || game.status !== 'ACTIVE') {
            exports.gameState.isSpawningNewGame = true;
            setTimeout(() => {
                spawnNewWaitingGame().finally(() => { exports.gameState.isSpawningNewGame = false; });
            }, 7000);
            return;
        }
        const settings = await getSettings();
        const feePct = settings?.platformFeePct || 10;
        const platformFee = game.prizePool * (feePct / 100);
        const netPrize = game.prizePool - platformFee;
        const splitPrize = netPrize / winners.length;
        const transactionOps = [];
        transactionOps.push(db_1.prisma.game.update({
            where: { id: game.id, status: 'ACTIVE' },
            data: { status: 'FINISHED', endTime: new Date(), winnerIds: winners.map(w => w.userId) }
        }));
        for (const winner of winners) {
            transactionOps.push(db_1.prisma.card.update({
                where: { id: winner.cardId },
                data: { isWinner: true }
            }));
            transactionOps.push(db_1.prisma.user.update({
                where: { id: winner.userId },
                data: { winningBalance: { increment: splitPrize } }
            }));
            transactionOps.push(db_1.prisma.transaction.create({
                data: {
                    userId: winner.userId,
                    amount: splitPrize,
                    type: 'WINNING',
                    status: 'COMPLETED',
                    reference: `WIN-${game.id.substring(0, 8)}-${winner.userId.substring(0, 4)}`
                }
            }));
        }
        await db_1.prisma.$transaction(transactionOps);
        const winnerNames = winners.map(w => w.username).join(' & ');
        const splitText = winners.length > 1 ? `(Split Pot! ${splitPrize.toFixed(2)} ETB each)` : `${splitPrize.toFixed(2)} ETB!`;
        const firstWinnerCard = winners.length > 0 && winners[0]?.cardId ? await db_1.prisma.card.findUnique({ where: { id: winners[0].cardId } }) : null;
        server_1.io.emit('game_ended', {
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
    }
    catch (err) {
        if (err.code === 'P2025') {
            console.log(`Game ${gameId} already finished.`);
        }
        else {
            console.error('Failed to process game finish:', err);
        }
    }
    // Always spawn a new waiting game after finishing
    exports.gameState.isSpawningNewGame = true;
    setTimeout(() => {
        spawnNewWaitingGame().finally(() => { exports.gameState.isSpawningNewGame = false; });
    }, 7000);
}
async function spawnNewWaitingGame() {
    try {
        const settings = await getSettings();
        const intervalSecs = settings?.gameIntervalSec ?? 120;
        const targetStart = new Date(Date.now() + intervalSecs * 1000);
        const newGame = await db_1.prisma.game.create({
            data: { status: 'WAITING', prizePool: 0, drawnNumbers: [], startTime: targetStart }
        });
        exports.gameState.waitingGameId = newGame.id;
        exports.gameState.waitingStartTime = targetStart;
        lastEmittedStartTime = targetStart.toISOString();
        server_1.io.emit('new_game_waiting', {
            gameId: newGame.id,
            startTime: targetStart.toISOString(),
            serverTime: Date.now()
        });
        console.log(`New WAITING game ${newGame.id} created, starts at ${targetStart.toISOString()}`);
    }
    catch (err) {
        console.error('Failed to spawn new waiting game:', err);
    }
}
let lastLeaderCheckTime = 0;
let cachedLeaderSettings = null;
async function engineLoop() {
    try {
        const now = new Date();
        // Only check DB for leadership every 5 seconds to drastically reduce latency
        if (!cachedLeaderSettings || now.getTime() - lastLeaderCheckTime > 5000) {
            cachedLeaderSettings = await db_1.prisma.settings.findUnique({ where: { id: 'singleton' } });
            lastLeaderCheckTime = now.getTime();
            if (cachedLeaderSettings) {
                const lockTimeout = isProduction ? 15000 : 20000;
                const leaderIsDead = !cachedLeaderSettings.engineLeaderId || !cachedLeaderSettings.engineHeartbeat || (now.getTime() - cachedLeaderSettings.engineHeartbeat.getTime() > lockTimeout);
                if (cachedLeaderSettings.engineLeaderId === serverId) {
                    // We are the leader, keep heartbeat alive
                    await db_1.prisma.settings.update({ where: { id: 'singleton' }, data: { engineHeartbeat: now } });
                    cachedLeaderSettings.engineHeartbeat = now;
                }
                else if (leaderIsDead) {
                    // Claim leadership
                    await db_1.prisma.settings.update({ where: { id: 'singleton' }, data: { engineLeaderId: serverId, engineHeartbeat: now } });
                    cachedLeaderSettings.engineLeaderId = serverId;
                    cachedLeaderSettings.engineHeartbeat = now;
                    console.log(`[Leader Election] Server ${serverId} claimed game engine leadership!`);
                }
                // Automated Daily Broadcast Logic (Only Leader executes this)
                if (cachedLeaderSettings.engineLeaderId === serverId) {
                    if (cachedLeaderSettings.autoAdvertMessage && cachedLeaderSettings.autoAdvertTime) {
                        const nowStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
                        const todayStr = now.toISOString().split('T')[0];
                        if (nowStr === cachedLeaderSettings.autoAdvertTime && cachedLeaderSettings.lastAutoAdvertDate !== todayStr) {
                            // Update last run date immediately to prevent duplicate triggers
                            await db_1.prisma.settings.update({
                                where: { id: 'singleton' },
                                data: { lastAutoAdvertDate: todayStr }
                            });
                            cachedLeaderSettings.lastAutoAdvertDate = todayStr;
                            // Trigger background broadcast
                            Promise.resolve().then(() => __importStar(require('../server'))).then(({ bot }) => {
                                if (bot) {
                                    db_1.prisma.user.findMany({ select: { telegramId: true } }).then(users => {
                                        let successCount = 0;
                                        (async () => {
                                            for (const user of users) {
                                                try {
                                                    if (cachedLeaderSettings.autoAdvertVideoUrl) {
                                                        await bot.telegram.sendVideo(user.telegramId, cachedLeaderSettings.autoAdvertVideoUrl, { caption: cachedLeaderSettings.autoAdvertMessage });
                                                    }
                                                    else if (cachedLeaderSettings.autoAdvertImageUrl) {
                                                        await bot.telegram.sendPhoto(user.telegramId, cachedLeaderSettings.autoAdvertImageUrl, { caption: cachedLeaderSettings.autoAdvertMessage });
                                                    }
                                                    else {
                                                        await bot.telegram.sendMessage(user.telegramId, cachedLeaderSettings.autoAdvertMessage);
                                                    }
                                                    successCount++;
                                                    await new Promise(r => setTimeout(r, 50));
                                                }
                                                catch (e) { }
                                            }
                                            console.log(`[Auto Broadcast] Sent to ${successCount} users.`);
                                        })();
                                    });
                                }
                            });
                        }
                    }
                }
            }
        }
        if (cachedLeaderSettings?.engineLeaderId !== serverId) {
            // We are not the leader, do absolutely nothing!
            return;
        }
        if (!exports.gameState.activeGameId && !exports.gameState.waitingGameId) {
            await syncCacheFromDB();
        }
        if (exports.gameState.activeGameId) {
            const now = Date.now();
            // GRACE PERIOD LOGIC
            if (exports.gameState.finishingEndTime > 0) {
                if (now >= exports.gameState.finishingEndTime) {
                    await processGameFinish(exports.gameState.activeGameId);
                }
                return; // Stop here, no more drawing!
            }
            const activeSettings = await getSettings();
            const drawIntervalMs = (activeSettings?.drawIntervalSec || 2) * 1000;
            if (now - exports.gameState.lastDrawTime >= drawIntervalMs) {
                exports.gameState.lastDrawTime = now;
                await drawNumber(exports.gameState.activeGameId);
            }
            return;
        }
        if (!exports.gameState.waitingGameId) {
            if (!exports.gameState.isSpawningNewGame) {
                await spawnNewWaitingGame();
            }
            return;
        }
        if (!exports.gameState.waitingGameId)
            return; // spawnNewWaitingGame failed
        const waitingSettings = await getSettings();
        const intervalSecs = waitingSettings?.gameIntervalSec ?? 120;
        if (!exports.gameState.waitingStartTime) {
            const targetStart = new Date(Date.now() + intervalSecs * 1000);
            await db_1.prisma.game.update({
                where: { id: exports.gameState.waitingGameId },
                data: { startTime: targetStart }
            });
            exports.gameState.waitingStartTime = targetStart;
            lastEmittedStartTime = targetStart.toISOString();
            server_1.io.emit('game_sync', { gameId: exports.gameState.waitingGameId, startTime: targetStart.toISOString(), serverTime: Date.now() });
        }
        // Only emit game_sync if startTime changed (avoid spamming every tick)
        const currentStartTimeISO = exports.gameState.waitingStartTime.toISOString();
        if (lastEmittedStartTime !== currentStartTimeISO) {
            lastEmittedStartTime = currentStartTimeISO;
            server_1.io.emit('game_sync', { gameId: exports.gameState.waitingGameId, startTime: currentStartTimeISO, serverTime: Date.now() });
        }
        const remainingMs = exports.gameState.waitingStartTime.getTime() - Date.now();
        if (remainingMs <= 0) {
            const cardCount = await db_1.prisma.card.count({ where: { gameId: exports.gameState.waitingGameId } });
            if (cardCount === 0) {
                const targetStart = new Date(Date.now() + intervalSecs * 1000);
                await db_1.prisma.game.update({
                    where: { id: exports.gameState.waitingGameId },
                    data: { startTime: targetStart }
                });
                exports.gameState.waitingStartTime = targetStart;
                lastEmittedStartTime = targetStart.toISOString();
                server_1.io.emit('game_sync', { gameId: exports.gameState.waitingGameId, startTime: targetStart.toISOString(), serverTime: Date.now() });
                return;
            }
            await db_1.prisma.game.update({
                where: { id: exports.gameState.waitingGameId },
                data: { status: 'ACTIVE' }
            });
            exports.gameState.activeGameId = exports.gameState.waitingGameId;
            exports.gameState.waitingGameId = null;
            exports.gameState.waitingStartTime = null;
            lastEmittedStartTime = null;
            // Subtract 10 seconds to ensure the first number draws immediately on the next tick
            exports.gameState.lastDrawTime = Date.now() - 10000;
            server_1.io.emit('game_started', { gameId: exports.gameState.activeGameId });
        }
    }
    catch (err) {
        console.error('Engine Loop Error:', err);
    }
}
async function drawNumber(gameId) {
    const freshGame = await db_1.prisma.game.findUnique({ where: { id: gameId } });
    if (!freshGame || freshGame.status !== 'ACTIVE') {
        exports.gameState.activeGameId = null;
        return;
    }
    const availableNumbers = Array.from({ length: 75 }, (_, i) => i + 1).filter(n => !freshGame.drawnNumbers.includes(n));
    if (availableNumbers.length === 0) {
        // All 75 numbers drawn — end the game and spawn a new one
        await db_1.prisma.game.update({
            where: { id: freshGame.id },
            data: { status: 'FINISHED', endTime: new Date() }
        });
        exports.gameState.activeGameId = null;
        server_1.io.emit('game_ended', { gameId: freshGame.id, message: 'No more numbers to draw!', winners: [], prize: 0 });
        exports.gameState.isSpawningNewGame = true;
        setTimeout(() => {
            spawnNewWaitingGame().finally(() => { exports.gameState.isSpawningNewGame = false; });
        }, 7000);
        return;
    }
    const randomIndex = Math.floor(Math.random() * availableNumbers.length);
    const drawnNumber = availableNumbers[randomIndex];
    const newDrawnNumbers = [...freshGame.drawnNumbers, drawnNumber];
    try {
        await db_1.prisma.game.update({
            where: { id: freshGame.id, status: 'ACTIVE' },
            data: { drawnNumbers: newDrawnNumbers }
        });
        server_1.io.emit('number_drawn', {
            gameId: freshGame.id,
            number: drawnNumber,
            drawnNumbers: newDrawnNumbers,
            calledCount: newDrawnNumbers.length
        });
    }
    catch (err) {
        if (err.code === 'P2025') {
            exports.gameState.activeGameId = null;
        }
        else {
            throw err;
        }
    }
}
async function createNewGame() {
    exports.gameState.waitingGameId = null;
    exports.gameState.activeGameId = null;
}
//# sourceMappingURL=engine.js.map
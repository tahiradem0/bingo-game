"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const db_1 = require("../db");
const router = (0, express_1.Router)();
// Middleware to check admin role
router.use(async (req, res, next) => {
    const telegramId = req.headers['x-telegram-id'];
    if (!telegramId)
        return res.status(401).json({ error: 'Unauthorized' });
    const user = await db_1.prisma.user.findUnique({ where: { telegramId } });
    if (!user)
        return res.status(404).json({ error: 'User not found' });
    if (user.role !== 'ADMIN') {
        // TEMPORARY: If there are no admins at all, let this user claim it
        const adminCount = await db_1.prisma.user.count({ where: { role: 'ADMIN' } });
        if (adminCount === 0) {
            await db_1.prisma.user.update({ where: { id: user.id }, data: { role: 'ADMIN' } });
            req.user = { ...user, role: 'ADMIN' };
            return next();
        }
        return res.status(403).json({ error: 'Forbidden: Admin only' });
    }
    req.user = user;
    next();
});
router.get('/stats', async (req, res) => {
    try {
        const totalUsers = await db_1.prisma.user.count();
        const totalGames = await db_1.prisma.game.count();
        // Sum of all successful deposits
        const deposits = await db_1.prisma.transaction.aggregate({
            where: { type: 'DEPOSIT', status: 'COMPLETED' },
            _sum: { amount: true }
        });
        const settings = await db_1.prisma.settings.findUnique({ where: { id: 'singleton' } });
        res.json({
            totalUsers,
            totalGames,
            totalRevenue: deposits._sum.amount || 0,
            settings: settings || {}
        });
    }
    catch (error) {
        res.status(500).json({ error: 'Failed to fetch stats' });
    }
});
router.post('/settings', async (req, res) => {
    try {
        const { gameIntervalSec, drawIntervalSec, maxCardsPerGame } = req.body;
        const updateData = {};
        if (gameIntervalSec !== undefined)
            updateData.gameIntervalSec = parseInt(gameIntervalSec);
        if (drawIntervalSec !== undefined)
            updateData.drawIntervalSec = parseInt(drawIntervalSec);
        if (maxCardsPerGame !== undefined)
            updateData.maxCardsPerGame = parseInt(maxCardsPerGame);
        const settings = await db_1.prisma.settings.upsert({
            where: { id: 'singleton' },
            update: updateData,
            create: {
                gameIntervalSec: updateData.gameIntervalSec || 120,
                drawIntervalSec: updateData.drawIntervalSec || 2,
                maxCardsPerGame: updateData.maxCardsPerGame || 2
            }
        });
        res.json(settings);
    }
    catch (error) {
        res.status(500).json({ error: 'Failed to update settings' });
    }
});
router.post('/force-start', async (req, res) => {
    try {
        const waitingGame = await db_1.prisma.game.findFirst({ where: { status: 'WAITING' } });
        if (!waitingGame)
            return res.status(400).json({ error: 'No waiting game to start' });
        // Set start time to 2 seconds from now
        const targetStart = new Date(Date.now() + 2000);
        await db_1.prisma.game.update({
            where: { id: waitingGame.id },
            data: { startTime: targetStart }
        });
        res.json({ success: true, message: 'Game start forced in 2 seconds.' });
    }
    catch (error) {
        res.status(500).json({ error: 'Failed to force start game' });
    }
});
exports.default = router;
//# sourceMappingURL=admin.js.map
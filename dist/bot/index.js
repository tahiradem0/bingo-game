"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setupBot = void 0;
const db_1 = require("../db");
const setupBot = (bot) => {
    bot.command('start', async (ctx) => {
        const telegramId = ctx.from.id.toString();
        const username = ctx.from.username;
        const firstName = ctx.from.first_name;
        const lastName = ctx.from.last_name;
        try {
            // Upsert user to ensure they are registered
            const user = await db_1.prisma.user.upsert({
                where: { telegramId },
                update: {
                    username,
                    firstName,
                    lastName,
                },
                create: {
                    telegramId,
                    username,
                    firstName,
                    lastName,
                    // Welcome bonus is 10.0 by default in Prisma schema
                },
            });
            const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
            await ctx.reply(`Welcome to Relax Bingo, ${firstName}! 🎉\n\nYou've received a 10 ETB Welcome Bonus to start playing right away.`, {
                reply_markup: {
                    inline_keyboard: [
                        [
                            {
                                text: '🎮 Play Relax Bingo',
                                web_app: { url: frontendUrl },
                            },
                        ],
                    ],
                },
            });
        }
        catch (error) {
            console.error('Error in /start command:', error);
            await ctx.reply('Welcome! Sorry, there was an error setting up your account right now.');
        }
    });
};
exports.setupBot = setupBot;
//# sourceMappingURL=index.js.map
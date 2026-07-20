import { Telegraf } from 'telegraf';
import { prisma } from '../db';

export const setupBot = (bot: Telegraf) => {
  bot.command('start', async (ctx) => {
    const telegramId = ctx.from.id.toString();
    const username = ctx.from.username;
    const firstName = ctx.from.first_name;
    const lastName = ctx.from.last_name;

    try {
      // Check if user already exists
      const existingUser = await prisma.user.findUnique({
        where: { telegramId }
      });

      // Upsert user to ensure they are registered
      const user = await prisma.user.upsert({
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
        },
      });

      // Telegram requires HTTPS for Web Apps. Fallback to MINI_APP_URL if FRONTEND_URL is http
      let frontendUrl = process.env.FRONTEND_URL || 'https://example.com';
      if (frontendUrl.startsWith('http://') && process.env.MINI_APP_URL) {
        frontendUrl = process.env.MINI_APP_URL;
      }
      const messageText = existingUser 
        ? `Welcome back to Relax Bingo, ${firstName}! 🎉\n\nClick below to resume your game.`
        : `Welcome to Relax Bingo, ${firstName}! 🎉\n\nYou've received a 10 ETB Welcome Bonus to start playing right away.`;

      await ctx.reply(
        messageText,
        {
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
        }
      );
    } catch (error) {
      console.error('Error in /start command:', error);
      await ctx.reply('Welcome! Sorry, there was an error setting up your account right now.');
    }
  });
};

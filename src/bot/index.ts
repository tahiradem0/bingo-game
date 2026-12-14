import crypto from 'crypto';
import { Telegraf } from 'telegraf';
import { prisma } from '../db';
import { config } from '../config';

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

      const settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });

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
          welcomeBonus: settings?.welcomeBonus ?? 10,
          referralCode: crypto.randomBytes(4).toString('hex')
        },
      });

      // Record the welcome bonus as a real bonus transaction for the admin
      // dashboard. The player already received it in `welcomeBonus`.
      if (!existingUser) {
        const welcomeAmount = Math.max(0, Number(settings?.welcomeBonus ?? 10));
        if (welcomeAmount > 0) {
          await prisma.transaction
            .create({
              data: {
                userId: user.id,
                amount: welcomeAmount,
                type: 'BONUS',
                status: 'COMPLETED',
                reference: `WELCOME-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
                metadata: { source: 'welcome' }
              }
            })
            .catch(() => undefined);
        }
      }

      // A /start ref_<code> payload attaches the new player to their referrer.
      if (!user.referralCode) {
        await prisma.user
          .update({ where: { id: user.id }, data: { referralCode: crypto.randomBytes(4).toString('hex') } })
          .catch(() => undefined);
      }
      const payload = String((ctx as any).startPayload || '').trim();
      const refCode = payload.replace(/^ref[_-]?/i, '');
      if (refCode && !user.referredById) {
        const referrer = await prisma.user.findUnique({
          where: { referralCode: refCode },
          select: { id: true }
        });
        if (referrer && referrer.id !== user.id) {
          const completedDeposits = await prisma.transaction.count({
            where: { userId: user.id, type: 'DEPOSIT', status: 'COMPLETED' }
          });
          if (completedDeposits === 0) {
            await prisma.user
              .update({ where: { id: user.id }, data: { referredById: referrer.id } })
              .catch(() => undefined);
          }
        }
      }

      // Telegram requires HTTPS for Web Apps. MINI_APP_URL wins when FRONTEND_URL is http.
      let frontendUrl = config.miniAppUrl || config.frontendUrl;
      if (!frontendUrl || (frontendUrl.startsWith('http://') && config.miniAppUrl)) {
        frontendUrl = config.miniAppUrl || frontendUrl;
      }
      if (!frontendUrl) {
        await ctx.reply('The game link is not configured yet. Please try again later.');
        return;
      }

      const bonus = settings?.welcomeBonus ?? 10;
      const messageText = existingUser
        ? `Welcome back to Relax Bingo, ${firstName}! 🎉\n\nClick below to resume your game.`
        : `Welcome to Relax Bingo, ${firstName}! 🎉\n\nYou've received a ${bonus} ETB Welcome Bonus to start playing right away.`;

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

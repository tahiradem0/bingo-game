"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const db_1 = require("../db");
const gameEngine_1 = require("../gameEngine");
const server_1 = require("../server");
const engine_1 = require("../game/engine");
const axios_1 = __importDefault(require("axios"));
const telegramAuth_1 = require("../middleware/telegramAuth");
const router = express_1.default.Router();
const CHAPA_SECRET_KEY = process.env.CHAPA_SECRET_KEY || 'CHASECK_TEST-xxxx';
// Apply telegram auth to protected routes
router.use('/user/wallet', telegramAuth_1.verifyTelegramWebAppData);
router.use('/user/transactions', telegramAuth_1.verifyTelegramWebAppData);
router.use('/user/sync', telegramAuth_1.verifyTelegramWebAppData);
router.use('/game/buy-card', telegramAuth_1.verifyTelegramWebAppData);
router.use('/game/bingo', telegramAuth_1.verifyTelegramWebAppData);
router.use('/wallet/deposit', telegramAuth_1.verifyTelegramWebAppData);
router.use('/wallet/withdraw', telegramAuth_1.verifyTelegramWebAppData);
// Get User Wallet (Uses x-telegram-id header)
router.get('/user/wallet', async (req, res) => {
    try {
        const telegramId = req.headers['x-telegram-id'];
        if (!telegramId)
            return res.status(400).json({ error: 'Missing telegram id' });
        const user = await db_1.prisma.user.findUnique({ where: { telegramId } });
        if (!user)
            return res.status(404).json({ error: 'User not found' });
        res.json(user);
    }
    catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Internal server error' });
    }
});
// Get User Transactions
router.get('/user/transactions', async (req, res) => {
    try {
        const telegramId = req.headers['x-telegram-id'];
        if (!telegramId)
            return res.status(400).json({ error: 'Missing telegram id' });
        const user = await db_1.prisma.user.findUnique({ where: { telegramId } });
        if (!user)
            return res.status(404).json({ error: 'User not found' });
        const transactions = await db_1.prisma.transaction.findMany({
            where: { userId: user.id },
            orderBy: { createdAt: 'desc' },
            take: 20
        });
        res.json(transactions);
    }
    catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Internal server error' });
    }
});
// Get User Profile
router.get('/user/:telegramId', async (req, res) => {
    try {
        const { telegramId } = req.params;
        const user = await db_1.prisma.user.findUnique({
            where: { telegramId }
        });
        if (!user) {
            return res.status(404).json({ error: 'User not found' });
        }
        res.json(user);
    }
    catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Internal server error' });
    }
});
// Create/Update User (On Bot Start or WebApp Init)
router.post('/user/sync', async (req, res) => {
    try {
        const { telegramId, username, firstName, lastName } = req.body;
        if (!telegramId)
            return res.status(400).json({ error: 'telegramId is required' });
        const user = await db_1.prisma.user.upsert({
            where: { telegramId },
            update: { username, firstName, lastName },
            create: { telegramId, username, firstName, lastName } // Welcome bonus is 10.0 automatically via schema
        });
        res.json(user);
    }
    catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Internal server error' });
    }
});
// Get Current Game
router.get('/game/current', async (req, res) => {
    try {
        const telegramId = req.headers['x-telegram-id'];
        const [game, user] = await Promise.all([
            db_1.prisma.game.findFirst({
                where: { status: { in: ['WAITING', 'ACTIVE'] } },
                orderBy: { createdAt: 'desc' }
            }),
            telegramId ? db_1.prisma.user.findUnique({ where: { telegramId } }) : Promise.resolve(null)
        ]);
        if (!game)
            return res.json({ status: 'NONE', message: 'No active game. Please wait for the server to start a new round.' });
        // Fetch the user's cards for this game
        let userCards = [];
        if (user) {
            userCards = await db_1.prisma.card.findMany({
                where: { gameId: game.id, userId: user.id }
            });
        }
        const settings = await (0, engine_1.getSettings)();
        res.json({ ...game, cards: userCards, user, serverTime: Date.now(), settings: {
                maxCardsPerGame: settings?.maxCardsPerGame || 2,
                cardPrice: settings?.cardPrice || 10,
                gameIntervalSec: settings?.gameIntervalSec || 120
            } });
    }
    catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Internal server error' });
    }
});
// Debug Engine
router.get('/game/debug-engine', async (req, res) => {
    res.json((0, engine_1.getEngineDebugState)());
});
// Get Taken Cards for Current Game (Issue #7: Parallelized)
router.get('/game/current/cards', async (req, res) => {
    try {
        const game = await db_1.prisma.game.findFirst({
            where: { status: 'WAITING' },
            orderBy: { createdAt: 'desc' },
            select: { id: true }
        });
        if (!game)
            return res.json([]);
        const cards = await db_1.prisma.card.findMany({
            where: { gameId: game.id },
            select: { cardNumber: true }
        });
        res.json(cards.map(c => c.cardNumber));
    }
    catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Internal server error' });
    }
});
// Buy a Bingo Card
router.post('/game/buy-card', async (req, res) => {
    try {
        const telegramId = req.headers['x-telegram-id'];
        const { cardNumber } = req.body;
        if (!telegramId)
            return res.status(400).json({ error: 'Missing telegram id' });
        if (!cardNumber || cardNumber < 1 || cardNumber > 400) {
            return res.status(400).json({ error: 'Invalid card number. Please choose between 1 and 400.' });
        }
        const [user, game] = await Promise.all([
            db_1.prisma.user.findUnique({ where: { telegramId } }),
            db_1.prisma.game.findFirst({
                where: { status: 'WAITING' },
                orderBy: { createdAt: 'desc' }
            })
        ]);
        console.log('[DEBUG buy-card] user:', user?.id, 'game:', game?.id, 'status:', game?.status);
        if (!user)
            return res.status(404).json({ error: 'User not found' });
        const userId = user.id;
        if (!game) {
            return res.status(400).json({ error: 'No game is available for buying cards' });
        }
        if (game.startTime && game.startTime.getTime() - Date.now() < 0) {
            return res.status(400).json({ error: 'Game has already started, too late to buy!' });
        }
        const gameId = game.id;
        // Use dynamic settings (Issue #14)
        const settings = await (0, engine_1.getSettings)();
        const CARD_PRICE = settings?.cardPrice || 10;
        const MAX_CARDS = settings?.maxCardsPerGame || 2;
        const totalBalance = user.welcomeBonus + user.depositBalance + user.winningBalance;
        if (totalBalance < CARD_PRICE) {
            return res.status(400).json({ error: 'Insufficient balance' });
        }
        // Check if user has already bought max cards
        const userCardCount = await db_1.prisma.card.count({
            where: { gameId, userId }
        });
        if (userCardCount >= MAX_CARDS) {
            return res.status(400).json({ error: `You can only buy up to ${MAX_CARDS} cards per game.` });
        }
        const isNewPlayer = userCardCount === 0;
        // Attempt to deduct. Priority: Bonus -> Deposit -> Winning
        let remain = CARD_PRICE;
        let newBonus = user.welcomeBonus;
        let newDeposit = user.depositBalance;
        let newWinning = user.winningBalance;
        if (newBonus >= remain) {
            newBonus -= remain;
            remain = 0;
        }
        else {
            remain -= newBonus;
            newBonus = 0;
        }
        if (remain > 0) {
            if (newDeposit >= remain) {
                newDeposit -= remain;
                remain = 0;
            }
            else {
                remain -= newDeposit;
                newDeposit = 0;
            }
        }
        if (remain > 0) {
            newWinning -= remain;
            remain = 0;
        }
        // Issue #8: Removed redundant userHasCard query — @@unique constraint + P2002 handler catches this
        // Deduct and create card in a transaction
        const [updatedUser, card] = await db_1.prisma.$transaction([
            db_1.prisma.user.update({
                where: { id: userId },
                data: {
                    welcomeBonus: newBonus,
                    depositBalance: newDeposit,
                    winningBalance: newWinning,
                    gamesPlayed: { increment: 1 }
                }
            }),
            db_1.prisma.card.create({
                data: {
                    gameId,
                    userId,
                    cardNumber,
                    gridData: (0, gameEngine_1.generateCardGrid)()
                }
            }),
            db_1.prisma.game.update({
                where: { id: gameId },
                data: {
                    prizePool: { increment: CARD_PRICE }, // Adds 10 ETB to prize pool
                    ...(isNewPlayer ? { playerCount: { increment: 1 } } : {})
                }
            }),
            db_1.prisma.transaction.create({
                data: {
                    userId,
                    amount: CARD_PRICE,
                    type: 'BUY_CARD',
                    status: 'COMPLETED'
                }
            })
        ]);
        // Broadcast to others that this card is taken
        server_1.io.emit('card_purchased', { gameId, cardNumber });
        // Issue #5: Emit prize pool update so other users see it in real-time
        const updatedGame = await db_1.prisma.game.findUnique({ where: { id: gameId }, select: { prizePool: true, playerCount: true } });
        if (updatedGame) {
            server_1.io.emit('prize_pool_updated', { gameId, prizePool: updatedGame.prizePool });
            if (isNewPlayer) {
                server_1.io.emit('player_count_updated', { gameId, playerCount: updatedGame.playerCount });
            }
        }
        res.json({ card, user: updatedUser });
    }
    catch (error) {
        if (error.code === 'P2002') {
            return res.status(400).json({ error: 'Card already taken, or you already bought a card for this game!' });
        }
        res.status(500).json({ error: 'Internal server error' });
    }
});
// Preview a card (see the grid before purchasing)
router.post('/game/preview-card', async (req, res) => {
    try {
        const { cardNumber } = req.body;
        if (!cardNumber || cardNumber < 1 || cardNumber > 400) {
            return res.status(400).json({ error: 'Invalid card number.' });
        }
        const grid = (0, gameEngine_1.generateCardGrid)();
        res.json({ cardNumber, gridData: grid });
    }
    catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Internal server error' });
    }
});
// Call Bingo
router.post('/game/bingo', async (req, res) => {
    try {
        const telegramId = req.headers['x-telegram-id'];
        if (!telegramId)
            return res.status(400).json({ error: 'Missing telegram id' });
        const [user, game] = await Promise.all([
            db_1.prisma.user.findUnique({ where: { telegramId } }),
            db_1.prisma.game.findFirst({
                where: { status: 'ACTIVE' },
                orderBy: { createdAt: 'desc' }
            })
        ]);
        if (!user)
            return res.status(404).json({ error: 'User not found' });
        if (!game)
            return res.status(400).json({ error: 'No active game to call BINGO on' });
        const cards = await db_1.prisma.card.findMany({
            where: { gameId: game.id, userId: user.id }
        });
        if (cards.length === 0)
            return res.status(400).json({ error: 'You do not have a card for this game' });
        let validCard = null;
        for (const card of cards) {
            if (card.isDisqualified)
                continue;
            const gridData = card.gridData;
            const isValid = (0, gameEngine_1.checkBingo)(gridData, game.drawnNumbers);
            if (isValid) {
                validCard = card;
                break;
            }
        }
        if (!validCard) {
            const penaltyAmount = 10;
            let newDeposit = user.depositBalance;
            let newWinning = user.winningBalance;
            if (newDeposit >= penaltyAmount) {
                newDeposit -= penaltyAmount;
            }
            else {
                const remainder = penaltyAmount - newDeposit;
                newDeposit = 0;
                newWinning = Math.max(0, newWinning - remainder);
            }
            const transactionOps = [
                db_1.prisma.user.update({
                    where: { id: user.id },
                    data: { depositBalance: newDeposit, winningBalance: newWinning }
                }),
                db_1.prisma.card.updateMany({
                    where: { gameId: game.id, userId: user.id },
                    data: { isDisqualified: true }
                }),
                db_1.prisma.transaction.create({
                    data: {
                        userId: user.id,
                        amount: penaltyAmount,
                        type: 'FEE',
                        status: 'COMPLETED',
                        reference: `PENALTY-FALSE-BINGO-${game.id.substring(0, 8)}`
                    }
                })
            ];
            await db_1.prisma.$transaction(transactionOps);
            return res.status(400).json({ error: 'FALSE BINGO! You have been disqualified and fined 10 ETB!' });
        }
        // 2. Delegate to Engine for Grace Period Processing
        const winnerName = user.username || user.firstName || 'A Player';
        const result = await (0, engine_1.registerBingoCall)(game.id, user.id, validCard.id, winnerName);
        if (!result.success) {
            return res.status(400).json({ error: result.reason });
        }
        res.json({ success: true, message: 'BINGO CALL RECEIVED! Checking for ties...' });
    }
    catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to call bingo' });
    }
});
// Deposit (Issue #12: Uses x-telegram-id header instead of userId in body)
router.post('/wallet/deposit', async (req, res) => {
    try {
        const telegramId = req.headers['x-telegram-id'];
        const { userId: bodyUserId, amount, phoneNumber, returnUrl } = req.body;
        if (!amount || amount <= 0)
            return res.status(400).json({ error: 'Invalid amount' });
        // Support both old (userId in body) and new (telegramId header) approaches
        let user;
        if (telegramId) {
            user = await db_1.prisma.user.findUnique({ where: { telegramId } });
        }
        else if (bodyUserId) {
            user = await db_1.prisma.user.findUnique({ where: { id: bodyUserId } });
        }
        if (!user)
            return res.status(404).json({ error: 'User not found' });
        const userId = user.id;
        const tx_ref = `TX-${Date.now()}-${userId.substring(0, 8)}`;
        await db_1.prisma.transaction.create({
            data: {
                userId,
                amount,
                type: 'DEPOSIT',
                status: 'PENDING',
                reference: tx_ref
            }
        });
        // If Chapa isn't configured, fallback to instant mock deposit for testing
        if (CHAPA_SECRET_KEY.includes('TEST-xxxx')) {
            await db_1.prisma.$transaction([
                db_1.prisma.transaction.update({ where: { reference: tx_ref }, data: { status: 'COMPLETED' } }),
                db_1.prisma.user.update({ where: { id: userId }, data: { depositBalance: { increment: amount } } })
            ]);
            return res.json({ success: true, message: 'Mock Deposit Successful (Add CHAPA_SECRET_KEY to .env to use real payments)' });
        }
        const chapaRequest = {
            amount: amount.toString(),
            currency: 'ETB',
            email: user.username ? `${user.username}@t.me` : 'test@relaxbingo.com',
            first_name: user.firstName || 'Player',
            last_name: user.lastName || 'RelaxBingo',
            phone_number: phoneNumber, // Passes the phone number to pre-fill Chapa's checkout page!
            tx_ref: tx_ref,
            callback_url: `${process.env.BACKEND_URL}/api/wallet/webhook`,
            return_url: returnUrl ? (returnUrl.includes('?') ? `${returnUrl}&tx_ref=${tx_ref}` : `${returnUrl}?tx_ref=${tx_ref}`) : `${process.env.MINI_APP_URL}`,
            customization: {
                title: "RelaxBingo",
                description: `Deposit ${amount} ETB to Relax Bingo wallet`
            }
        };
        const chapaResponse = await axios_1.default.post('https://api.chapa.co/v1/transaction/initialize', chapaRequest, {
            headers: {
                Authorization: `Bearer ${CHAPA_SECRET_KEY}`,
                'Content-Type': 'application/json'
            }
        });
        if (chapaResponse.data && chapaResponse.data.status === 'success') {
            return res.json({ success: true, checkoutUrl: chapaResponse.data.data.checkout_url, txRef: tx_ref });
        }
        else {
            return res.status(400).json({ error: 'Failed to initialize Chapa payment' });
        }
    }
    catch (error) {
        console.error(error.response?.data || error);
        res.status(500).json({ error: error.response?.data?.message || error.message || 'Failed to deposit' });
    }
});
// Chapa Webhook
router.post('/wallet/webhook', async (req, res) => {
    try {
        const hash = req.headers['x-chapa-signature'] || req.headers['chapa-signature'];
        // Verify HMAC signature to prevent hackers from faking payments
        const crypto = require('crypto');
        const secret = process.env.CHAPA_WEBHOOK_SECRET || process.env.CHAPA_SECRET_KEY || '';
        const generatedHash = crypto.createHmac('sha256', secret).update(JSON.stringify(req.body)).digest('hex');
        if (hash !== generatedHash) {
            console.warn('Invalid Chapa Webhook Signature');
            return res.status(401).send('Forbidden');
        }
        const { event, data } = req.body;
        if (event === 'charge.success') {
            const tx = await db_1.prisma.transaction.findFirst({ where: { reference: data.tx_ref } });
            if (tx && tx.status === 'PENDING') {
                try {
                    // Use strict 'where: { status: PENDING }' to prevent double-spend race conditions!
                    await db_1.prisma.$transaction([
                        db_1.prisma.transaction.update({
                            where: { id: tx.id, status: 'PENDING' },
                            data: { status: 'COMPLETED' }
                        }),
                        db_1.prisma.user.update({
                            where: { id: tx.userId },
                            data: { depositBalance: { increment: tx.amount } }
                        })
                    ]);
                }
                catch (e) {
                    if (e.code === 'P2025')
                        console.log('Transaction already processed concurrently');
                }
            }
        }
        res.sendStatus(200);
    }
    catch (error) {
        console.error('Webhook error:', error);
        res.sendStatus(200); // Always return 200 to prevent Chapa from retrying
    }
});
// Chapa Verification (Fallback for Local Testing)
router.get('/wallet/verify/:tx_ref', async (req, res) => {
    try {
        const { tx_ref } = req.params;
        const tx = await db_1.prisma.transaction.findUnique({ where: { reference: tx_ref } });
        if (!tx)
            return res.status(404).json({ error: 'Transaction not found' });
        if (tx.status !== 'PENDING')
            return res.json({ success: true, message: 'Transaction already processed' });
        const verifyRes = await axios_1.default.get(`https://api.chapa.co/v1/transaction/verify/${tx_ref}`, {
            headers: { Authorization: `Bearer ${CHAPA_SECRET_KEY}` }
        });
        if (verifyRes.data?.data?.status === 'success') {
            try {
                await db_1.prisma.$transaction([
                    db_1.prisma.transaction.update({
                        where: { id: tx.id, status: 'PENDING' },
                        data: { status: 'COMPLETED' }
                    }),
                    db_1.prisma.user.update({
                        where: { id: tx.userId },
                        data: { depositBalance: { increment: tx.amount } }
                    })
                ]);
                return res.json({ success: true, message: 'Payment verified successfully!' });
            }
            catch (e) {
                if (e.code === 'P2025') {
                    return res.json({ success: true, message: 'Payment already verified concurrently' });
                }
                throw e;
            }
        }
        res.status(400).json({ error: 'Payment not successful yet' });
    }
    catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to verify transaction' });
    }
});
// Withdraw (Issues #11, #12, #14: uses telegramId header, DB transaction, dynamic settings)
router.post('/wallet/withdraw', async (req, res) => {
    try {
        const telegramId = req.headers['x-telegram-id'];
        const { userId: bodyUserId, amount, phoneNumber } = req.body;
        // Support both old (userId in body) and new (telegramId header) approaches
        let user;
        if (telegramId) {
            user = await db_1.prisma.user.findUnique({ where: { telegramId } });
        }
        else if (bodyUserId) {
            user = await db_1.prisma.user.findUnique({ where: { id: bodyUserId } });
        }
        if (!user)
            return res.status(404).json({ error: 'User not found' });
        const userId = user.id;
        // Use dynamic settings (Issue #14)
        const settings = await (0, engine_1.getSettings)();
        const WITHDRAWAL_FEE = settings?.withdrawalFee || 20.0;
        const MIN_WITHDRAWAL = settings?.minWithdrawal || 50.0;
        const MIN_GAMES = settings?.minGamesPlayed || 5;
        if (amount < MIN_WITHDRAWAL) {
            return res.status(400).json({ error: `Minimum withdrawal is ${MIN_WITHDRAWAL} ETB` });
        }
        if (user.gamesPlayed < MIN_GAMES) {
            return res.status(400).json({ error: `You must play at least ${MIN_GAMES} games` });
        }
        const availableWithdrawal = user.depositBalance + user.winningBalance;
        if (availableWithdrawal < amount) {
            return res.status(400).json({ error: 'Insufficient funds for withdrawal' });
        }
        // Deduct amount. Priority: winningBalance, then depositBalance.
        let remain = amount;
        let newWinning = user.winningBalance;
        let newDeposit = user.depositBalance;
        if (newWinning >= remain) {
            newWinning -= remain;
            remain = 0;
        }
        else {
            remain -= newWinning;
            newWinning = 0;
        }
        if (remain > 0) {
            newDeposit -= remain;
            remain = 0;
        }
        // The user receives: amount - WITHDRAWAL_FEE
        const finalAmount = amount - WITHDRAWAL_FEE;
        // Issue #11: Wrap everything in a single DB transaction
        await db_1.prisma.$transaction([
            db_1.prisma.user.update({
                where: { id: userId },
                data: {
                    winningBalance: newWinning,
                    depositBalance: newDeposit
                }
            }),
            db_1.prisma.transaction.create({
                data: {
                    userId,
                    amount,
                    type: 'WITHDRAW',
                    status: 'COMPLETED',
                    reference: `WD-${Date.now()}`
                }
            }),
            db_1.prisma.transaction.create({
                data: {
                    userId,
                    amount: WITHDRAWAL_FEE,
                    type: 'FEE',
                    status: 'COMPLETED',
                    reference: `FEE-${Date.now()}`
                }
            })
        ]);
        res.json({ success: true, finalAmount, message: 'Withdrawal processed successfully' });
    }
    catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to process withdrawal' });
    }
});
exports.default = router;
//# sourceMappingURL=api.js.map
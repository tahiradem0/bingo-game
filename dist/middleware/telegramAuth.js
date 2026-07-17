"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.verifyTelegramWebAppData = verifyTelegramWebAppData;
const crypto_1 = __importDefault(require("crypto"));
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
function verifyTelegramWebAppData(req, res, next) {
    const initData = req.headers['x-telegram-init-data'];
    const telegramId = req.headers['x-telegram-id'];
    // In local development, if no BOT_TOKEN is set or initData is empty, allow mock bypass if ID is '123456789'
    if ((!BOT_TOKEN || BOT_TOKEN === 'YOUR_TELEGRAM_BOT_TOKEN_HERE') && telegramId === '123456789') {
        return next();
    }
    if (!initData || !BOT_TOKEN) {
        return res.status(401).json({ error: 'Unauthorized: Missing initData or Bot Token not configured.' });
    }
    try {
        const urlParams = new URLSearchParams(initData);
        const hash = urlParams.get('hash');
        if (!hash) {
            return res.status(401).json({ error: 'Unauthorized: No hash found in initData.' });
        }
        urlParams.delete('hash');
        // Sort parameters alphabetically
        const keys = Array.from(urlParams.keys()).sort();
        const dataCheckString = keys.map(key => `${key}=${urlParams.get(key)}`).join('\n');
        // Create secret key using bot token
        const secretKey = crypto_1.default.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
        // Calculate expected hash
        const expectedHash = crypto_1.default.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
        if (hash !== expectedHash) {
            return res.status(401).json({ error: 'Unauthorized: Invalid Telegram signature.' });
        }
        // Check if the auth date is too old (e.g., older than 24 hours to prevent replay attacks)
        const authDate = parseInt(urlParams.get('auth_date') || '0', 10);
        const now = Math.floor(Date.now() / 1000);
        if (now - authDate > 86400) {
            return res.status(401).json({ error: 'Unauthorized: Telegram session expired.' });
        }
        // Validate that the ID in the token matches the requested header
        const userString = urlParams.get('user');
        if (userString) {
            const user = JSON.parse(userString);
            if (user.id.toString() !== telegramId) {
                return res.status(401).json({ error: 'Unauthorized: Telegram ID mismatch.' });
            }
        }
        next();
    }
    catch (err) {
        console.error('Telegram auth verification failed:', err);
        return res.status(401).json({ error: 'Unauthorized: Failed to verify signature.' });
    }
}
//# sourceMappingURL=telegramAuth.js.map
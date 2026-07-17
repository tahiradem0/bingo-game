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
exports.bot = exports.io = void 0;
const express_1 = __importDefault(require("express"));
const http_1 = __importDefault(require("http"));
const socket_io_1 = require("socket.io");
const telegraf_1 = require("telegraf");
const cors_1 = __importDefault(require("cors"));
const dotenv_1 = __importDefault(require("dotenv"));
const helmet_1 = __importDefault(require("helmet"));
const express_rate_limit_1 = __importDefault(require("express-rate-limit"));
const db_1 = require("./db");
dotenv_1.default.config({ override: true });
const app = (0, express_1.default)();
const server = http_1.default.createServer(app);
const allowedOrigins = process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : ['http://localhost:5173', 'http://localhost:3000', '*'];
const corsOptions = {
    origin: function (origin, callback) {
        if (!origin || allowedOrigins.includes(origin) || allowedOrigins.includes('*')) {
            callback(null, true);
        }
        else {
            callback(new Error('Not allowed by CORS'));
        }
    }
};
exports.io = new socket_io_1.Server(server, {
    cors: corsOptions
});
const engine_1 = require("./game/engine");
app.use((0, helmet_1.default)());
app.use((0, cors_1.default)(corsOptions));
app.use(express_1.default.json());
// API Rate Limiting
const apiLimiter = (0, express_rate_limit_1.default)({
    windowMs: 1 * 60 * 1000, // 1 minute
    max: 120, // 120 requests per minute per IP
    standardHeaders: true,
    legacyHeaders: false,
});
app.use('/api', apiLimiter);
const api_1 = __importDefault(require("./routes/api"));
const admin_1 = __importDefault(require("./routes/admin"));
app.use('/api', api_1.default);
app.use('/api/admin', admin_1.default);
// Global Error Handler
app.use((err, req, res, next) => {
    console.error('Unhandled Error:', err);
    res.status(500).json({ error: 'Internal Server Error' });
});
// Socket.io connection handling
exports.io.on('connection', (socket) => {
    console.log('A user connected:', socket.id);
    (0, engine_1.sendSyncToSocket)(socket);
    socket.on('disconnect', () => {
        console.log('User disconnected:', socket.id);
    });
});
// Telegram Bot Setup
const botToken = process.env.TELEGRAM_BOT_TOKEN;
exports.bot = null;
if (!botToken || botToken === 'YOUR_TELEGRAM_BOT_TOKEN_HERE') {
    console.warn('TELEGRAM_BOT_TOKEN is missing or invalid in .env. Telegram Bot will not start (API and Socket.io are still running).');
}
else {
    exports.bot = new telegraf_1.Telegraf(botToken);
    exports.bot.start((ctx) => {
        // You'd ideally put your Mini App URL here
        const webAppUrl = process.env.MINI_APP_URL || 'https://example.com';
        ctx.reply('Welcome to Relax Bingo! Click the button below to start playing.', {
            reply_markup: {
                inline_keyboard: [
                    [{ text: 'Play Relax Bingo', web_app: { url: webAppUrl } }]
                ]
            }
        });
    });
    const launchBot = () => {
        exports.bot.launch().then(() => {
            console.log('Telegram Bot is running');
        }).catch((err) => {
            console.error('Failed to launch bot (likely 409 conflict during deploy):', err);
            console.log('Retrying bot launch in 5 seconds...');
            setTimeout(launchBot, 5000);
        });
    };
    launchBot();
}
// Graceful Shutdown
const shutdown = async (signal) => {
    console.log(`\n${signal} signal received: shutting down gracefully...`);
    if (exports.bot) {
        try {
            exports.bot.stop(signal);
            console.log('Telegram bot stopped.');
        }
        catch (e) { }
    }
    server.close(() => {
        console.log('HTTP server closed.');
    });
    Promise.resolve().then(() => __importStar(require('./game/engine'))).then(({ stopEngine }) => stopEngine());
    if (exports.bot)
        exports.bot.stop(signal);
    await db_1.prisma.$disconnect();
    console.log('Database disconnected.');
    process.exit(0);
};
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
// Basic API route
app.get('/', (req, res) => {
    res.send('Relax Bingo API is running');
});
const PORT = process.env.PORT || 3000;
// Trigger restart for Chapa config
server.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
    (0, engine_1.startEngine)();
});
//# sourceMappingURL=server.js.map
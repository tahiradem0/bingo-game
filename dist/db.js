"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.prisma = void 0;
const client_1 = require("@prisma/client");
require("dotenv/config");
exports.prisma = new client_1.PrismaClient({
    datasources: {
        db: {
            url: process.env.DATABASE_URL,
        },
    },
    // Optimize for Neon serverless: fewer connections, longer timeout
    // Neon free tier allows max 9 concurrent connections
    // connection_limit=5 leaves room for PgBouncer overhead + admin connections
});
// Graceful shutdown: release DB connections when nodemon restarts
// This prevents the P2024 "connection pool exhausted" error
process.on('SIGINT', async () => {
    await exports.prisma.$disconnect();
    process.exit(0);
});
process.on('SIGTERM', async () => {
    await exports.prisma.$disconnect();
    process.exit(0);
});
process.on('SIGUSR2', async () => {
    await exports.prisma.$disconnect();
    process.kill(process.pid, 'SIGUSR2');
});
//# sourceMappingURL=db.js.map
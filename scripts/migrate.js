// Prisma migrations need a direct database connection. Pooled connections
// (Neon/pgbouncer, connection poolers on Render) cannot hold the session
// advisory lock Prisma takes, which produced P1017/P1002 and left the lock
// stuck on the pooled backend.
//
// This wrapper gives the Prisma CLI the direct URL while the app itself keeps
// using the pooled DATABASE_URL at runtime.
require('dotenv').config({ quiet: true });

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) {
  console.error('[migrate] DATABASE_URL (or DIRECT_URL) is not set.');
  process.exit(1);
}

const host = url.replace(/^[^@]*@/, '').split('/')[0];
console.log(`[migrate] prisma migrate deploy via ${host}`);

const prismaCli = path.join(__dirname, '..', 'node_modules', 'prisma', 'build', 'index.js');
const result = spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: url }
});

if (result.error) {
  console.error('[migrate] could not start Prisma:', result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);

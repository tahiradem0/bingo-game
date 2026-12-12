# Relax Bingo — Reliability, Speed & User-Flow Fix Plan

> Generated from a full read of the backend (`src/`), Prisma schema, and frontend (`frontend/src/`).
> Ordered so that money/security is fixed before UX, and UX before micro-optimisation.

## Implementation status

Phases 0–3 and the core of Phase 4 are implemented in this repository:

- Backend: signed Telegram identity + session tokens, mock-deposit lockout, raw-body Chapa webhook
  verification, atomic purchases/withdrawals, per-game BINGO grace state, atomic draw SQL, delta
  socket broadcasts, payout queue, admin session tokens, full settings validation, indexes.
- Frontend: one-tap card buying (the preview/review step was removed), server-driven price/limits,
  BINGO gated by a local win check, single delegated event handlers, reconnect/resync,
  dynamic deposit/withdraw forms, pending-withdrawal UI, dismissible celebration, admin payout queue.
- Hardening extras: gzip compression, stricter limiter on money mutations, escaped player names in
  the UI, atomic false-BINGO claims, settlement guarded by `ACTIVE → FINISHED`, a 1-second
  final-number BINGO window so the 75th draw cannot discard a valid call, secure post-payment
  return URLs, and grace-state restore if a settlement transaction fails so no winner is lost.
- Latency tuning: the engine tick is 250 ms, the BINGO grace window is 1 s (so the winner
  announcement is immediate), and the next waiting game starts after a 1.5 s delay. The backend
  also serves `frontend/dist` when present, so the Mini App and the API share one origin and the
  frontend loads from the same host (assets are cached for 1 h). The preview/review endpoint and
  UI were removed; tapping a card number buys it in one tap.
- Payouts: the queue shows the **net** amount to send (gross minus fee) plus gross/fee details, and
  approve/reject pushes a live `payout_updated` socket event to the affected player (reject refreshes
  the refunded balance).
- Verification: `npm test` (card determinism + BINGO rules), `npx tsc --noEmit`, and
  `cd frontend && npm run build` all pass.

**Before deploying:** set the variables in `.env.example`, run
`npx prisma migrate deploy` (or `npx prisma db push`), and rebuild (`npm run build`,
`cd frontend && npm run build`). The baseline migration is idempotent, so it is safe on a fresh
database and on one previously created with `prisma db push`. Never enable
`ALLOW_MOCK_DEPOSITS` in production.

**Known limitation:** BINGO grace state is in-memory, which is correct for a single backend
instance. If you run multiple instances behind a load balancer, move grace state to Postgres or
route socket + BINGO traffic to the leader.

## 0. Definition of Done

"Perfect" is not a state — these are the measurable goals for this plan:

| Area | Target |
|---|---|
| Money safety | No balance change can be duplicated, skipped, or overwritten by a concurrent request |
| Privacy | A user can never read or modify another user's wallet/profile |
| Purchase flow | The card the player previews is **exactly** the card they buy |
| Bingo flow | The BINGO button is only actionable when a valid line exists locally (no accidental fines) |
| Withdraw flow | Payout phone is captured, stored, and visible to the admin payout queue |
| Limits | Card price, max cards, min withdrawal, fees come from server settings everywhere |
| Perceived speed | Tap → visual feedback < 100 ms; number tick < 150 ms after server draw |
| Load | First meaningful render < 2.5 s on a mid-range phone; API p95 < 300 ms |
| Engine cost | ≤ 2 DB round-trips per drawn number; no full-state payload per tick |

---

## 1. User Flow Map — What Breaks Today

### A. Open Mini App / onboarding
1. Telegram `/start` → bot upserts user → button opens Mini App.
2. Landing page forces an extra **PLAY NOW** click, then runs a fake 1–3 s progress bar even if `init()` finished.
3. `init()` calls `syncUser()` before anything else; on any failure the whole app shows "Failed to connect".

**Issues**
- Landing adds a click for no reason inside Telegram; progress is cosmetic and can outlast/undershoot real loading.
- `syncUser` sends `telegramId` from JS instead of the verified auth identity (see P0-3).
- No offline/slow-network state; no retry besides reload.

### B. Lobby → preview → buy
1. `GET /game/current` → `GET /game/current/cards` → render a **400-cell** selection grid.
2. User taps a cell, taps **Preview**, gets a random grid from `previewCard`.
3. User taps **Buy**, and the server generates a **different** random grid at purchase.

**Issues**
- Preview ≠ purchase (P1-1) — the single most visible product bug.
- Price text is hardcoded `10 ETB` while the server price is dynamic (P1-4).
- No direct "buy" path; preview round-trip is mandatory.
- 400 cells + one `addEventListener` per cell + full `renderPlay()` after every tap/toggle (P2-1).
- A card taken by another player mid-flow only updates via socket; no conflict feedback on buy.

### C. Active round → mark → BINGO
1. `number_drawn` arrives with the **entire drawn array** every 1–2 s.
2. Auto-mark updates DOM; manual mode adds click listeners to all card cells.
3. **BINGO is always enabled**, even with no line → false-bingo fine.

**Issues**
- Always-on BINGO button invites the 10 ETB penalty (P1-2).
- `new_game_waiting` and `card_purchased` handlers are registered **twice** → duplicate renders and races (P1-3).
- Full-state broadcast grows O(75) per tick per client (P2-2).
- The 100 ms countdown interval runs forever, including when the tab is hidden (P2-3).
- "Wake Server & Buy" mutates button text on a timer — fragile and confusing.

### D. Win / round end
- `game_ended` shows a 7 s celebration overlay, then re-renders.
- `iAmWinner` is set on any successful call, even if the round is later voided.

**Issues**
- Overlay cannot be dismissed and blocks joining the next round (P1-5).
- No balance refresh after a win; wallet stat stays stale until next fetch.

### E. Deposit
1. Enter amount + phone → `POST /wallet/deposit`.
2. Chapa checkout opens via `Telegram.WebApp.openLink` (external browser).
3. `tx_ref` is stored in localStorage; on return the app auto-verifies.

**Issues**
- If `CHAPA_SECRET_KEY` is missing, the default secret triggers **instant mock credit of any amount** (P0-1).
- On browser return, the Mini App may not be reopened automatically; verification relies on the user finding the app again (P1-6).
- Generic "Deposit failed" hides the real Chapa error (P1-7).
- No server-side min/max amount validation beyond `> 0`.

### F. Withdraw
1. User enters amount **and Telebirr phone**.
2. `withdraw(amount)` sends **only the amount** — the phone is discarded.
3. Server immediately marks the transaction `COMPLETED` and returns "success".

**Issues**
- Payout details are never stored, so the admin cannot actually pay (P0-4).
- "Successfully withdrew" is shown before any payout exists (P1-8).
- UI hardcodes min 50 / fee 20 while server settings are dynamic (P1-4).
- No `PENDING → APPROVED/PAID/FAILED` lifecycle; no admin queue.

### G. Admin
- Single shared password in `localStorage`, sent as `x-admin-secret`.
- Settings endpoint only updates interval/max-cards/advert fields — **not** fees, card price, min withdrawal, welcome bonus.
- History does 1 user query per game (N+1).
- Broadcast loops all users with 50 ms delay, no batching/queue.

**Issues**
- Admin compromise = full control; password lives in browser storage (P0-5).
- Missing settings controls make the "dynamic" settings half-implemented (P1-4).
- No payout/deposit approval screens at all (P0-4).

---

## 2. Issue Register

### P0 — Stop the bleeding (money / security)

| ID | File:line | Issue | Fix | Acceptance |
|---|---|---|---|---|
| P0-1 | `src/routes/api.ts:10,419` | Default Chapa key `CHASECK_TEST-xxxx` enables instant mock deposits of any amount | Remove fallback. Mock only when `NODE_ENV !== 'production' && ALLOW_MOCK_DEPOSITS === 'true'`. Fail fast at boot in production if Chapa env missing | Production boot refuses to start without real key; no code path credits balance without a verified payment |
| P0-2 | `src/routes/api.ts:56,93-121` | `/user/:telegramId` public; `/game/current` embeds full user object | Add auth; return only `{ id, username, firstName, totalBalance }` for self; move wallet to `/user/wallet` | No endpoint returns another user's balances/role/telegramId |
| P0-3 | `src/routes/api.ts:75-90`, `middleware/telegramAuth.ts:6-57` | Auth verifies header only; `/user/sync` trusts body `telegramId` | Middleware sets `req.telegramId` from signed initData; routes use it, ignore body IDs | Attempt to sync another ID returns 403; body ID has no effect |
| P0-4 | `src/routes/api.ts:545-630` | Withdrawal ignores phone, marks COMPLETED, no payout | Add `payoutPhone` + `payoutName` to `Transaction`, validate phone, create `PENDING` withdraw; admin `approve/reject/mark-paid` endpoints; only deduct on approve or hold funds in escrow | Withdrawal appears in admin queue with phone; balance reflects pending hold; user sees "Pending approval" |
| P0-5 | `src/routes/admin.ts:13-34`, `frontend/src/api.js:19-25` | Shared static password in localStorage | Admin auth = Telegram ID allowlist + short-lived HMAC session token; timing-safe compare; rate limit; remove secret from localStorage (use httpOnly cookie or in-memory token) | Stolen localStorage value cannot authenticate; admin actions require fresh signed session |
| P0-6 | `src/routes/api.ts:232-265` | Read-modify-write balances → lost updates / double spend | Interactive transaction + `SELECT ... FOR UPDATE` (or conditional `updateMany` with `>=` guards); re-check card count inside the transaction | 20 concurrent buy-card requests never leave negative balance nor free cards |
| P0-7 | `src/routes/api.ts:365` | Constant penalty reference → second false call hits unique constraint, rolls back disqualification, returns 500 | Unique `PENALTY-${gameId}-${userId}-${Date.now()}`; return proper 400/409 | Two false calls in one round: second is rejected cleanly, first penalty stands |
| P0-8 | `src/routes/api.ts:463-503` | Webhook signs `JSON.stringify(body)`; non-constant-time compare; no amount/currency check | `express.raw` for webhook route, HMAC over raw bytes, `crypto.timingSafeEqual`, verify `tx_ref` amount/currency/status with Chapa before credit; idempotent `updateMany where status=PENDING` | Replayed + tampered webhooks never credit twice; legit Chapa payload passes |
| P0-9 | `src/game/engine.ts:95-114` | Global grace period/winners not keyed by game | `Map<gameId, { endTime, winners }>`; pass gameId everywhere | Two overlapping games cannot mix winners |
| P0-10 | `src/routes/api.ts:129-131` | Public debug endpoint leaks serverId/state | Gate behind admin auth or `NODE_ENV !== 'production'` | 404/401 in production for non-admin |
| P0-11 | multiple | `settings.x \|\| default` makes 0 impossible (fees/price/interval) | Replace with `??` and clamp/validate admin input | Admin can set fee to 0 and it stays 0 |

### P1 — User-flow correctness (visible to players)

| ID | File:line | Issue | Fix | Acceptance |
|---|---|---|---|---|
| P1-1 | `api.ts:247,289-300` | Preview grid ≠ purchased grid | Deterministic grid: `hash(gameId + ':' + cardNumber)` → seeded PRNG, same on preview & buy; expose a `gridHash` for verification | Preview and buy return identical `gridData` for the same game/card |
| P1-2 | `Play.js:468-494` | BINGO always enabled | Compute `hasBingo` locally with `checkBingo(grid, drawn)`; enable only when true; show "No line yet" hint; keep server as source of truth | Button disabled until a line exists; false-bingo fine practically unreachable |
| P1-3 | `Play.js:546,602,707,728` | Duplicate socket handlers (`card_purchased`, `new_game_waiting`) | Register each event once; named handlers; `off` before `on` | One render per event (instrument with a counter) |
| P1-4 | `Play.js:387,445`, `Transactions.js:21,89,107,115`, admin settings | Hardcoded price/limits/fees | Public `GET /api/config` (or reuse `game.settings`) → pass through state; render price, min, fee, max cards dynamically; complete admin settings endpoint | Changing card price in admin immediately changes lobby button and fee preview |
| P1-5 | `Play.js:766-834` | Celebration overlay blocks next round for 7 s | Dismiss button + tap-to-close; cap at 3 s if a new round is waiting; refresh wallet | User can join the new round immediately |
| P1-6 | `Transactions.js:52-82`, `main.js:27-54` | Deposit return/verification is fragile | On tab focus/visibility, auto-verify pending `tx_ref`; show "I've paid — verify" button; deep-link back into Telegram; clear on success | Returning from Chapa verifies without manual navigation |
| P1-7 | `Transactions.js:76-77` | Swallowed errors | Use axios interceptor + map server errors; show retry and support contact | No generic "failed" without a reason |
| P1-8 | `Transactions.js:114-115`, `api.ts:594` | Withdraw shows success before payout | Show "Pending approval", disable repeat request, show status in wallet; backend returns `PENDING` | No "success" toast until admin marks paid |
| P1-9 | `api.ts:154-286` | Purchase UX | Add direct Buy (preview optional), optimistic UI, disable double-tap, refresh balance from response, conflict toast on `P2002` | Buy completes in one tap; taken-card race shows clear message |
| P1-10 | `socket.js`, `Play.js` | No reconnect/resync | On `connect`/`reconnect`, call `/game/current`; connection banner; exponential backoff | Airplane-mode toggle recovers without reload |
| P1-11 | `api.ts:239`, `engine` | `gamesPlayed` increments per card, not per finished game | Increment when game finishes for participants (or rename UI to "Cards bought" and keep eligibility rule consistent) | Withdraw eligibility matches rules text |
| P1-12 | `engine.ts:265-268` | Advert time uses local hours + UTC date | Store timezone or use a single UTC comparison; use cron-like `lastAutoAdvertDate` check | Daily advert fires exactly once per day |
| P1-13 | `main.js:157-199`, `index.html` | Landing gate + fake progress | Auto-start in Telegram; keep landing only for browser; tie progress to real milestones | Mini App reaches lobby in one step |

### P2 — Speed & scale

| ID | Where | Issue | Fix | Target |
|---|---|---|---|---|
| P2-1 | `Play.js:159-290,292-495` | Full `renderPlay` re-render per toggle/buy; ~400 cells × listeners | Event delegation on container; render selection grid once; update only changed nodes; keep card DOM stable | Toggle/tap < 50 ms, no layout flash |
| P2-2 | `engine.ts:428-433` | Full `drawnNumbers` array broadcast every tick | Emit `{number, calledCount}`; clients append; full snapshot only on connect/new game | Payload < 100 B per tick |
| P2-3 | `Play.js:638-680` | 100 ms interval always on | 1 s interval + CSS/rAF; pause on `visibilitychange` | No CPU burn in background |
| P2-4 | `engine.ts:397-441` | Read game → compute → write array per draw (2 queries + race) | Atomic `UPDATE ... SET drawnNumbers = array_append(...) WHERE id=$1 AND status='ACTIVE' AND NOT ($2 = ANY(drawnNumbers))` via `$executeRaw`; keep in-memory mirror | 1 query/draw; no lost draws |
| P2-5 | `engine.ts:242-304` | Settings read every 5 s + separate 60 s cache; 500 ms loop | Single settings cache (5 s TTL), tick aligned to draw interval | ≤ 1 settings query / 5 s per instance |
| P2-6 | `admin.ts:68-85` | History N+1 (one user query per game) | One `findMany` for all winner IDs, group in memory | 2 queries total |
| P2-7 | schema | Missing hot-path indexes | `@@index([status, createdAt])` on Game; `@@index([gameId, userId])` on Card; `@@index([userId, createdAt])` on Transaction | All hot queries indexed |
| P2-8 | `api.ts:93-126` | `/game/current` runs game+user+cards+settings separately | `include` cards for user; return slim user; cache settings | Single round-trip, < 150 ms |
| P2-9 | `api.ts:134-151` | Extra `/current/cards` request during lobby | Include `takenCardNumbers` in `/game/current` (max 400 ints, ~1 KB gzip) or push snapshot on socket connect | Remove one request per visit |
| P2-10 | `server.ts` | No compression; 120/min global limit | `compression()`; separate limits for read vs mutate; `keepAliveTimeout` tuning | Smaller payloads, fewer 429s |
| P2-11 | `db.ts:4-13` | Pool comment says 5 but URL not configured | Set `connection_limit`/`pool_timeout` in `DATABASE_URL` for Neon; add query timeout | No P2024 under load |
| P2-12 | `main.js:104` | All tabs render eagerly on init | Lazy-load non-play tabs; preconnect to API; cache `/config` | TTI < 2.5 s |

---

## 3. Performance Work — Detailed

### Backend
1. **Atomic draw** (P2-4): one SQL statement, no read-before-write. Keep a per-game in-memory `Set` for `availableNumbers` and rebuild on process start/reconnect. Persist purely for durability/replay.
2. **Snapshot + delta protocol**: `game_state` on connect; `number_drawn {number, calledCount, gameId}` afterwards. This also fixes clients that miss ticks during reconnect.
3. **Batch writes**: `prizePool` increment is already atomic; make balance changes atomic (`{ increment/decrement }` with guards).
4. **Leader heartbeat** stays at 5 s, but read settings once and reuse for draw interval + fee + advert. Add `SELECT pg_try_advisory_lock` alternative if you want stronger single-leader guarantees.
5. **Compression + caching**: gzip/brotli for JSON; `Cache-Control: public, max-age=31536000, immutable` for built assets.
6. **Indexes** (P2-7) via one Prisma migration.
7. **Observability**: `/healthz` (no auth, no internal state) and log slow queries in dev; keep `/debug-engine` admin-only.

### Frontend
1. **State-driven DOM**, not string re-renders: keep refs to the countdown, stats, ball history, card grids; update text/classes only.
2. **Event delegation**: one click handler per container instead of 400+.
3. **Card selection grid**: render once per game; update only the changed cell on `card_purchased`. Add a "show only available" filter and a number search — 400 cells is a lot on a phone.
4. **BINGO gating**: compute locally after each mark; toggle `disabled` + style. Add haptic feedback on valid line.
5. **Timer**: 1 s tick, `visibilitychange` pause, resync on focus.
6. **Lazy tabs**: `import()` for Wallet/Deposit/Withdraw/Rules; play tab is the only eager path.
7. **Socket**: `transports: ['websocket']` (fallback polling), reconnection with backoff, `connect` → resync, `disconnect` → banner.
8. **Assets**: preload fonts/logo, use `width/height` to avoid CLS, consider WebP for `hero.png`/`logo.png`.

---

## 4. Execution Phases

Each phase is independently shippable and testable.

### Phase 0 — Quick wins (½ day)
- [x] P0-10 hide debug endpoint
- [x] P0-11 `||` → `??` + validation
- [x] P1-3 remove duplicate socket handlers
- [x] P2-3 timer 1 s + visibility pause
- [x] Add `.env.example`, fail-fast config validation at boot
- [x] Add `backend_cf.log`/`frontend_cf.log` to `.gitignore`, `git rm --cached`
- [x] `prestart` rebuild + `dist/` untracked from git (built on start)

**Test:** `npm run build`; load app; verify one render per event; fees can be 0.

### Phase 1 — Money & auth (1–2 days)
- [x] P0-1 mock deposit gate
- [x] P0-2/P0-3 identity from initData only; slim responses
- [x] P0-5 admin session auth + allowlist
- [x] P0-6 atomic purchase transaction with row lock
- [x] P0-7 unique penalty reference
- [x] P0-8 raw-body webhook + amount verification + idempotency
- [x] P0-9 per-game grace period
- [x] P0-4 withdraw schema + pending lifecycle + admin queue endpoints
- [x] Bonus: false BINGO claims cards atomically (no double fine)
- [x] Bonus: round settlement only credits the process that transitions `ACTIVE → FINISHED`

**Test:** concurrency script (20 parallel buys, 10 parallel webhooks, 2 false bingos, withdraw without/with phone); all invariants hold.

### Phase 2 — User flow (2–3 days)
- [x] P1-1 deterministic preview = purchase
- [x] P1-2 BINGO gated by local check
- [x] P1-4 dynamic price/limits/fees in UI + full admin settings
- [x] P1-8 pending withdrawal UI + wallet status
- [x] P1-9 one-tap buy (no preview step)
- [x] P1-6 deposit return/auto-verify
- [x] P1-5 dismissible celebration
- [x] P1-10 reconnect/resync
- [x] P1-13 landing skip inside Telegram

**Test:** walk the 7 flows in section 1 on a phone inside Telegram; every step has feedback and a recovery path.

### Phase 3 — Speed (1–2 days)
- [x] P2-4 atomic draw + in-memory set
- [x] P2-2 delta broadcast + snapshot on connect
- [x] P2-1/P2-3 DOM refactor and timer
- [x] P2-6 history batching
- [x] P2-7 indexes migration
- [x] P2-8/P2-9 single game-state call
- [x] P2-10 compression + rate-limit split
- [ ] P2-11 pool config (documented in `.env.example`; set `connection_limit` per host)
- [ ] P2-12 lazy tabs + preconnect (play tab still eager)

**Test:** 100 simulated clients; p95 draw→render < 150 ms; server DB round-trips per draw = 1; Lighthouse mobile perf ≥ 85.

### Phase 4 — Hardening (ongoing)
- [x] Unit tests: `checkBingo`, grid determinism, free space, column ranges
- [ ] Integration tests against a disposable Postgres (Docker/Neon branch)
- [ ] Rate limit per Telegram ID on mutating endpoints (IP-based limit is in place)
- [ ] Structured logs + error tracking (Sentry or similar)
- [ ] Backup/restore runbook for Postgres
- [x] Partial admin audit trail: `processedBy` records who approved/rejected a payout

---

## 5. Schema / Migration Notes

```prisma
model Transaction {
  // existing...
  payoutPhone String?   // Telebirr phone for WITHDRAW
  payoutName  String?
  processedBy String?   // admin telegramId
  metadata    Json?
  @@index([userId, createdAt])
  @@index([type, status, createdAt])
}

model Game {
  @@index([status, createdAt])
}

model Card {
  @@index([gameId, userId])
}
```

- Withdrawal status lifecycle: `PENDING → COMPLETED | FAILED`; use existing enum (no new enum needed) or add `APPROVED`.
- If you prefer no migration for payout phone, store it in `Transaction.metadata`; explicit columns are easier to query.
- Deterministic grids require no schema change; optionally store `gridHash` on `Card` for audit.

---

## 6. Test Matrix

| Scenario | Expected |
|---|---|
| 2 devices, same card number, simultaneous buy | One succeeds; other gets 409 "Card already taken"; balance deducted once |
| 20 parallel buys with balance for 1 card | Exactly 1 success; no negative balance |
| Webhook delivered twice / replayed | Credit once |
| Webhook with tampered amount | Rejected |
| False BINGO twice in one round | First disqualifies + fines; second returns 409 cleanly |
| Tap a card number | Card bought in one tap; grid matches purchase |
| BINGO with no line | Button disabled |
| Withdraw with phone | PENDING record with phone; admin sees it; balance held once |
| Two engines / restart mid-game | No duplicate draws; clients resync |
| Airplane mode during round | Auto-reconnect + full state restore |

---

## 7. Rollout

1. Ship Phase 0 behind no flags (safe).
2. Phase 1 requires a DB migration + env changes: deploy during low traffic; keep old admin password path until new admin login is verified.
3. Phase 2 is frontend + API response shape: version the response (`settings` object) and support both for one release.
4. Phase 3 perf changes are internal; monitor `number_drawn` delivery and DB latency.
5. Keep `FIX_PLAN.md` updated; tick items in the same PR that ships them.

---

## 8. Decisions (resolved for this implementation)

1. **Payouts:** Manual. Withdrawals are held as `PENDING`, balances are deducted immediately, and an
   admin marks paid/rejects from the payout queue. Rejection refunds the exact source balances.
2. **Fairness:** Deterministic seeded grids (`gameId + cardNumber`) are used, so preview equals
   purchase. No extra `gridHash` column is required.
3. **Games-played rule:** Counted per finished round for every distinct player with a card.
4. **Admin auth:** Password login → short-lived HMAC session token in `sessionStorage`, plus rate
   limiting. `ADMIN_TELEGRAM_IDS` is used for withdrawal notifications and the Telegram file-upload
   target; it is **not** treated as an authentication factor because a plain browser header is
   spoofable. Use a strong `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET`.
5. **Deployment:** Single backend instance assumed for in-memory BINGO grace. Leader election still
   prevents duplicate draws if a second instance is started, but BINGO calls should reach the leader.

---

## 9. Troubleshooting: "Failed to connect to server" in the Mini App

That screen means the frontend's request to the API failed (network, CORS, wrong URL, or the API is
down) — it is not a game-engine bug.

1. Check the API is reachable: `GET https://<api-host>/healthz` should return `{"ok":true,...}`.
2. Open devtools inside the Telegram Desktop Mini App and check the failing request URL. The app now
   shows the API base URL and the server's error message on the failure screen.
3. `VITE_API_URL` is baked in at **build** time. If the API host or tunnel URL changed, rebuild the
   frontend (`cd frontend && npm run build`) and redeploy it.
4. If the frontend and API use different origins, the API must allow the frontend origin. Set
   `ALLOWED_ORIGINS`, or `FRONTEND_URL`/`MINI_APP_URL` (the server derives allowed origins from
   them).
5. Simplest deployment: let the backend serve the built frontend. Build the frontend, run the
   backend, point `MINI_APP_URL` at the **backend** URL, and leave `VITE_API_URL` empty. The backend
   serves `frontend/dist` and `/api` from one origin.
6. After pulling, run the schema migration (`npx prisma migrate deploy`, or `npx prisma db push` if
   the database was created that way). The payout columns are new.
7. Telegram requires an HTTPS `web_app` URL; `http://` or `localhost` will not open inside Telegram.

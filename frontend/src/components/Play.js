import {
  getCurrentGame,
  getTakenCards,
  buyCard,
  callBingo,
  getConfig,
  getUser,
  cancelCards,
  getWinners,
  getStreak,
  claimStreak
} from '../api.js';
import { socket } from '../socket.js';
import { showToast, escapeHtml } from '../utils.js';
import { renderCallerBoard, updateCallerBoard } from './CallerBoard.js';
import { renderStatsBar, updateStat } from './StatsBar.js';
import { playSound, renderSoundToggle, attachSoundToggleEvent } from './SoundManager.js';

let currentGameId = null;
let cachedGame = null;
let myCards = [];
let drawnNumbers = new Set();
let drawnHistory = [];
let takenCardsList = new Set();
let autoMarkEnabled = localStorage.getItem('joybingo_automark') !== 'false';
let runtimeConfig = { cardPrice: 10, maxCardsPerGame: 5 };
let playContainer = null;
let renderToken = 0;
let isFirstLoad = true;
let cachedWinners = [];
let cachedStreak = null;

let localTimerInterval = null;
let currentTargetTime = 0;
let currentIntervalSec = 120;
let serverTimeOffset = 0;
let timeStuckOnZero = 0;
let autoBingoPending = false;
let lastAutoBingoCount = -1;

export const renderBingoCard = (cardData, drawnSet, isWinnerDisplay = false) => {
  const letters = ['B', 'I', 'N', 'G', 'O'];

  let html = `<div class="bingo-card ${isWinnerDisplay ? 'winner-card-display' : ''}">
    <div class="bingo-header">
      ${letters.map((letter) => `<span>${letter}</span>`).join('')}
    </div>
    <div class="bingo-grid">
  `;

  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      const num = cardData[r][c];
      const isFree = num === 0;
      const isMarked = isFree || drawnSet.has(num);

      let classes = 'bingo-cell';
      if (isFree) classes += ' free';
      if (isMarked) classes += ' marked';

      html += `<div class="${classes}" data-num="${num}">${isFree ? '★' : num}</div>`;
    }
  }

  html += `</div></div>`;
  return html;
};

export const formatBingoNumber = (num) => {
  if (num === 0) return '★';
  if (num <= 15) return `B-${num}`;
  if (num <= 30) return `I-${num}`;
  if (num <= 45) return `N-${num}`;
  if (num <= 60) return `G-${num}`;
  return `O-${num}`;
};

const getBallColClass = (num) => {
  if (num <= 15) return 'ball-col-0';
  if (num <= 30) return 'ball-col-1';
  if (num <= 45) return 'ball-col-2';
  if (num <= 60) return 'ball-col-3';
  return 'ball-col-4';
};

const renderBallHistory = () => {
  if (drawnHistory.length === 0) return '';
  const lastBalls = drawnHistory.slice(-5).reverse();
  let html = `<div class="ball-history">`;
  lastBalls.forEach((num, index) => {
    html += `<div class="ball-history-item recent-${index} ${getBallColClass(num)}" title="${formatBingoNumber(num)}">${num}</div>`;
  });
  html += `</div>`;
  return html;
};

const money = (value) => Number(value || 0).toFixed(2);

const renderJackpotBanner = (game) => {
  const jackpot = game?.jackpot;
  if (!jackpot?.enabled || !(Number(jackpot.amount) > 0)) return '';
  return `
    <div class="jackpot-banner">
      <span class="jackpot-spark" aria-hidden="true">✦</span>
      <div class="jackpot-body">
        <span class="jackpot-label">MEGA JACKPOT</span>
        <span class="jackpot-amount" id="jackpot-amount">${money(jackpot.amount)} ETB</span>
        <span class="jackpot-sub">Win in ${jackpot.maxCalls || 18} calls or fewer</span>
      </div>
      <span class="jackpot-glow" aria-hidden="true"></span>
    </div>
  `;
};

const renderLiveStrip = (game) => {
  const settings = game?.settings || runtimeConfig || {};
  if (!settings.liveCountEnabled) return '';
  return `
    <div class="live-strip">
      <span class="live-pill"><span class="live-dot"></span><b id="live-players">${game?.livePlayers ?? 0}</b> online</span>
      <span class="live-room"><span class="live-room-dot"></span>${game?.playerCount || 0} playing this room</span>
      <button id="btn-howto" class="help-chip" aria-label="How to play">?</button>
    </div>
  `;
};

const renderWinnersTicker = () => {
  if (!cachedWinners.length) return '';
  const items = cachedWinners
    .map(
      (entry) => `
        <span class="ticker-item">
          <span class="ticker-medal" aria-hidden="true">${entry.jackpot ? '💎' : '🏆'}</span>
          <span class="ticker-name">${escapeHtml(entry.name)}</span>
          <span class="ticker-prize">${money(entry.prize)} ETB</span>
        </span>
      `
    )
    .join('');
  return `
    <div class="winners-ticker">
      <span class="ticker-label">Recent wins</span>
      <div class="ticker-viewport">
        <div class="ticker-track">${items}${items}</div>
      </div>
    </div>
  `;
};

const renderStreakCard = () => {
  const streak = cachedStreak;
  if (!streak?.enabled) return '';
  const rewards = (streak.rewards || []).slice(0, 7);
  const days = rewards
    .map((amount, index) => {
      const day = index + 1;
      const done = day < streak.streak || (day === streak.streak && streak.claimedToday);
      const today = day === streak.streak && !streak.claimedToday;
      return `
        <div class="streak-day ${done ? 'done' : ''} ${today ? 'today' : ''}">
          <span class="streak-day-label">D${day}</span>
          <span class="streak-day-amount">${money(amount)}</span>
        </div>
      `;
    })
    .join('');
  const action = streak.claimable
    ? `<button id="btn-claim-streak" class="streak-claim">Claim ${money(streak.reward)} ETB</button>`
    : `<button class="streak-claim claimed" disabled>Claimed today ✓</button>`;
  return `
    <div class="streak-card">
      <div class="streak-head">
        <span class="streak-title">Daily streak</span>
        <span class="streak-fire">🔥 <b>${streak.streak}</b> day${streak.streak === 1 ? '' : 's'}</span>
      </div>
      <div class="streak-days">${days}</div>
      ${action}
    </div>
  `;
};

const totalBalanceOf = (game) =>
  (game?.user?.depositBalance || 0) + (game?.user?.winningBalance || 0) + (game?.user?.welcomeBonus || 0);

export const renderPlay = async (container) => {
  playContainer = container;
  const token = ++renderToken;

  if (isFirstLoad) {
    container.innerHTML = `
      <div class="play-loading">
        <div class="play-loading-ring" aria-hidden="true"></div>
        <p class="play-loading-text">Loading...</p>
      </div>
    `;
    isFirstLoad = false;
  }

  try {
    const [game, winners, streak] = await Promise.all([
      getCurrentGame(),
      getWinners().catch(() => []),
      getStreak().catch(() => null)
    ]);
    if (token !== renderToken) return;

    // /game/current already returns the public settings, so skip the extra
    // /config request (and its CORS round trip) on load.
    runtimeConfig = game.settings || (await getConfig());
    cachedGame = game;
    cachedWinners = Array.isArray(winners) ? winners : [];
    cachedStreak = streak;

    if (game.status === 'NONE') {
      stopLocalTimer();
      container.innerHTML = `
        ${renderStatsBar(game, totalBalanceOf(game))}
        ${renderJackpotBanner(game)}
        ${renderLiveStrip(game)}
        ${renderWinnersTicker()}
        <div class="glass wallet-card">
          <h2>${game.message}</h2>
          <button id="btn-refresh-game" class="btn" style="margin-top: 20px;">Check for a new round</button>
        </div>
      `;
      bindStaticEvents(container);
      return;
    }

    currentGameId = game.id;
    drawnNumbers = new Set(game.drawnNumbers || []);
    drawnHistory = [...(game.drawnNumbers || [])];
    myCards = game.cards || [];
    takenCardsList = new Set(game.takenCardNumbers || []);

    if (game.serverTime) serverTimeOffset = game.serverTime - Date.now();

    if (game.status === 'WAITING') {
      // Older servers did not include takenCardNumbers; only then ask for them.
      // An empty array is valid (no cards taken) and must not trigger a request.
      if (!Array.isArray(game.takenCardNumbers)) {
        try {
          const taken = await getTakenCards();
          takenCardsList = new Set(taken);
        } catch {
          // Non-fatal: the server still validates the purchase.
        }
      }
      if (game.startTime) {
        currentTargetTime = new Date(game.startTime).getTime();
        startLocalTimer();
      }
    } else {
      stopLocalTimer();
    }

    updatePlayUI(container, game);
  } catch (error) {
    if (token !== renderToken) return;
    container.innerHTML = `
      <div class="glass wallet-card" style="text-align: center; border: 2px solid #ff3b30;">
        <h2 style="color: #ff3b30; margin-bottom: 10px;">Connection Error</h2>
        <p style="margin-bottom: 20px;">${error?.response?.data?.error || error.message || 'The server might be restarting. Please try again.'}</p>
        <button id="btn-retry-game" class="btn">Retry Connection</button>
      </div>
    `;
    bindStaticEvents(container);
  }
};

const updatePlayUI = (container, game) => {
  // Never re-derive the clock offset from `game.serverTime` here: that value
  // was captured when the game was fetched, so using it on a later local
  // re-render (e.g. right after buying a card) would shift the offset by the
  // seconds that have elapsed and make the countdown jump forward.
  const totalBalance = totalBalanceOf(game);
  const maxCards = runtimeConfig.maxCardsPerGame || game?.settings?.maxCardsPerGame || 5;
  const minPlayers = Math.max(1, Number(runtimeConfig.minPlayersToStart || 2));
  const roomPlayers = Number(game?.playerCount || 0);

  let ui = renderStatsBar(game, totalBalance);
  ui += renderJackpotBanner(game);
  ui += renderLiveStrip(game);
  ui += renderWinnersTicker();

  ui += `
    <div class="controls-row">
      <div class="toggle-container ${autoMarkEnabled ? 'is-on' : ''}" id="toggle-automark">
        <span class="toggle-bolt" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z"/></svg>
        </span>
        <span class="toggle-label">Auto Mode</span>
        <span class="toggle-state" id="automark-state">${autoMarkEnabled ? 'ON' : 'OFF'}</span>
        <input type="checkbox" id="automark-cb" class="automark-input" ${autoMarkEnabled ? 'checked' : ''}>
      </div>
      ${renderSoundToggle()}
    </div>
  `;

  if (game.status === 'WAITING') {
    currentIntervalSec = Math.max(1, Number(runtimeConfig.gameIntervalSec) || 120);

    let initialTimer = '--:--';
    let initialProgress = 0;
    if (game.startTime) {
      const remainingSeconds = Math.max(
        0,
        Math.floor((new Date(game.startTime).getTime() - (Date.now() + serverTimeOffset)) / 1000)
      );
      const m = Math.floor(remainingSeconds / 60).toString().padStart(2, '0');
      const s = (remainingSeconds % 60).toString().padStart(2, '0');
      initialTimer = `${m}:${s}`;
      initialProgress = Math.max(
        0,
        Math.min(100, ((currentIntervalSec - remainingSeconds) / currentIntervalSec) * 100)
      );
    }

    const countdownUI = `
      <div class="countdown" id="countdown-timer">${initialTimer}</div>
      <div class="countdown-track" aria-hidden="true">
        <div class="countdown-fill" id="countdown-progress" style="width: ${initialProgress.toFixed(1)}%"></div>
      </div>
    `;

    // Taken numbers are removed from the grid, not shown as black cells.
    const availableNumbers = Array.from({ length: 400 }, (_, i) => i + 1).filter(
      (num) => !takenCardsList.has(num)
    );

    const cartelSlots = Array.from({ length: maxCards })
      .map((_, i) => {
        const owned = myCards.length > i;
        return `
          <div class="cartel-slot ${owned ? 'owned' : myCards.length === i ? 'next' : ''}">
            <span class="cartel-dot" aria-hidden="true"></span>
            <div class="cartel-text">
              <span class="cartel-name">Cartel ${String.fromCharCode(65 + i)}</span>
              <span class="cartel-sub">${owned ? 'Card #' + myCards[i].cardNumber : 'Select below'}</span>
            </div>
            ${
              owned
                ? `<span class="cartel-check" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 13 4 4L19 7"/></svg></span>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    ui += `
      <div class="waiting-panel">
        <div class="waiting-pill">
          <span class="waiting-pill-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5-11-6.5Z"/></svg>
          </span>
          <span>Next Game In</span>
        </div>

        ${countdownUI}

        ${
          roomPlayers < minPlayers
            ? `<div class="waiting-note">
                 <span class="waiting-note-dot"></span>
                 Waiting for ${minPlayers - roomPlayers} more player${minPlayers - roomPlayers === 1 ? '' : 's'}
                 <b>${roomPlayers}/${minPlayers}</b>
               </div>`
            : ''
        }

        ${renderStreakCard()}

        <div class="shelf-head">
          <span>Your cards</span>
          <span class="shelf-count">${myCards.length} / ${maxCards}</span>
        </div>

        <div class="cartel-row">${cartelSlots}</div>

        ${
          myCards.length > 0 && roomPlayers < minPlayers
            ? `<button id="btn-cancel-cards" class="btn ghost cancel-cards-btn">
                 Cancel & refund ${money(myCards.length * Number(runtimeConfig.cardPrice || 10))} ETB
               </button>`
            : ''
        }
    `;

    if (myCards.length < maxCards) {
      ui += `
        <div class="buy-grid-wrap">
          <div class="card-selection-grid">
            ${availableNumbers
              .map((num) => `<div class="select-card-cell available" data-num="${num}">${num}</div>`)
              .join('')}
          </div>
          ${availableNumbers.length === 0 ? '<div class="grid-empty">All cards are taken for this game.</div>' : ''}
        </div>

        <div class="buy-hint">Tap a number to buy · <b>${runtimeConfig.cardPrice ?? 10} ETB</b> per card</div>
      `;
    } else {
      ui += `
        <div class="full-message">
          <span class="full-check" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 13 4 4L19 7"/></svg>
          </span>
          <div class="full-text">
            <strong>You're in!</strong>
            <span>Maximum ${maxCards} cards purchased</span>
          </div>
        </div>
      `;
    }

    ui += `</div>`;

    if (myCards.length > 0) {
      ui += `<div class="my-cards-stack">`;
      ui += myCards
        .map((card) => `<div class="card-container">${renderBingoCard(card.gridData, drawnNumbers)}</div>`)
        .join('');
      ui += `</div>`;
    }
  } else if (game.status === 'ACTIVE') {
    ui += renderBallHistory();
    ui += `<div class="active-game-layout">`;
    ui += `<div class="left-panel">${renderCallerBoard(drawnNumbers)}</div>`;
    ui += `<div class="right-panel">`;

    if (myCards.length === 0) {
      let spectatorName = 'Spectator';
      if (game.user?.username) spectatorName = '@' + game.user.username;
      else if (game.user?.firstName) spectatorName = game.user.firstName;
      ui += `
        <div class="glass wallet-card spectator-message" style="border: 2px solid var(--accent); text-align: center; overflow: hidden;">
          <h3 style="color: var(--accent); margin-bottom: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; width: 100%; display: block;" title="${escapeHtml(spectatorName)}">${escapeHtml(spectatorName)}</h3>
          <h2>WAIT UNTIL THIS GAME ENDS</h2>
          <p style="color: #4cd964; font-weight: bold; margin-top: 10px;">You'll join the next round.</p>
        </div>
      `;
    } else {
      // Always draw the marks for numbers that are already called, so a
      // re-render keeps the card in sync with the caller board.
      ui += myCards
        .map((card) => `<div class="card-container">${renderBingoCard(card.gridData, drawnNumbers)}</div>`)
        .join('');

      const allDisqualified = myCards.every((card) => card.isDisqualified);
      if (allDisqualified) {
        ui += `<button id="btn-disqualified" class="btn" style="margin-top: 5px; background: #ff3b30; box-shadow: 0 4px 0 #cc2922;">DISQUALIFIED (Skip)</button>`;
      }
    }
    ui += `</div></div>`;
  }

  container.innerHTML = ui;
  bindStaticEvents(container);
  attachSoundToggleEvent();
  autoCallBingo();
};

const checkBingoOnCard = (grid) => {
  const drawn = new Set(drawnNumbers);
  drawn.add(0);

  for (let r = 0; r < 5; r++) if (grid[r].every((num) => drawn.has(num))) return true;
  for (let c = 0; c < 5; c++) {
    let match = true;
    for (let r = 0; r < 5; r++) {
      if (!drawn.has(grid[r][c])) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }

  let diag1 = true;
  let diag2 = true;
  for (let i = 0; i < 5; i++) {
    if (!drawn.has(grid[i][i])) diag1 = false;
    if (!drawn.has(grid[i][4 - i])) diag2 = false;
  }
  if (diag1 || diag2) return true;

  return drawn.has(grid[0][0]) && drawn.has(grid[0][4]) && drawn.has(grid[4][0]) && drawn.has(grid[4][4]);
};

// No BINGO button: claim the win automatically. The server still validates
// the card, so a wrong claim is rejected. After a rejected claim, wait for the
// next drawn number before trying again.
const autoCallBingo = async () => {
  if (autoBingoPending) return;
  const hasBingo = myCards.some((card) => !card.isDisqualified && checkBingoOnCard(card.gridData));
  if (!hasBingo) return;
  if (drawnNumbers.size === lastAutoBingoCount) return;

  lastAutoBingoCount = drawnNumbers.size;
  autoBingoPending = true;
  try {
    showToast('BINGO! Checking your card...', 'success');
    await callBingo();
  } catch (error) {
    const message = error?.response?.data?.error || 'Your card is not a valid BINGO yet.';
    showToast(message, 'error');
  } finally {
    autoBingoPending = false;
  }
};

// One-tap buy: tapping an available card number buys it immediately.
// The card is locked on screen at once, so the tap feels instant. If the
// server rejects the buy, the cell becomes available again.
const pendingBuys = new Set();
const buyCardNow = async (num) => {
  if (takenCardsList.has(num) || pendingBuys.has(num)) return;
  pendingBuys.add(num);

  const cell = document.querySelector(`.select-card-cell[data-num="${num}"]`);
  const oldClass = cell ? cell.className : '';

  // Optimistic lock: mark it taken now, both for this user and (through the
  // card_purchased broadcast) for every other user.
  takenCardsList.add(num);
  if (cell) {
    cell.classList.remove('available', 'selected');
    cell.classList.add('taken', 'pending');
  }

  try {
    const result = await buyCard(num);
    playSound('purchase');

    if (result.card) myCards.push(result.card);
    takenCardsList.add(num);
    if (result.user && cachedGame) cachedGame.user = result.user;

    showToast(`Card #${num} purchased successfully!`, 'success');

    if (playContainer) {
      if (cachedGame) {
        cachedGame.cards = myCards;
        cachedGame.takenCardNumbers = Array.from(takenCardsList);
      }
      updatePlayUI(playContainer, cachedGame);
    }
  } catch (error) {
    const message = error?.response?.data?.error || 'Failed to buy card';
    showToast(message, 'error');

    if (error?.response?.status === 409) {
      // Another player got it first: keep it taken.
      takenCardsList.add(num);
      if (playContainer) renderPlay(playContainer);
    } else {
      // The buy failed: give the card back on screen.
      takenCardsList.delete(num);
      if (cell) {
        cell.className = oldClass;
        cell.innerText = num;
      }
    }
  } finally {
    pendingBuys.delete(num);
  }
};
const bindStaticEvents = (container) => {
  // Single delegated click handler per render (replaces hundreds of listeners).
  container.onclick = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    // The whole Auto Mode pill is a tap target, not only the small box.
    const autoToggle = target.closest('#toggle-automark');
    if (autoToggle && target.id !== 'automark-cb' && !target.closest('label')) {
      const cb = autoToggle.querySelector('#automark-cb');
      if (cb) {
        cb.checked = !cb.checked;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return;
    }

    const selectCell = target.closest('.select-card-cell');
    if (selectCell && !selectCell.classList.contains('taken')) {
      buyCardNow(Number(selectCell.dataset.num));
      return;
    }

    const bingoCell = target.closest('.bingo-cell');
    if (bingoCell && !autoMarkEnabled && !bingoCell.classList.contains('free')) {
      const num = Number(bingoCell.dataset.num);
      if (drawnNumbers.has(num)) {
        bingoCell.classList.toggle('marked');
        autoCallBingo();
      } else {
        showToast('That number has not been drawn yet!', 'warning');
      }
      return;
    }

    const id = target.closest('button')?.id;
    if (!id) return;

    if (id === 'btn-disqualified') {
      myCards = [];
      if (cachedGame) cachedGame.cards = [];
      showToast('Skipping the rest of this game...', 'info');
      if (playContainer) updatePlayUI(playContainer, cachedGame);
    } else if (id === 'btn-retry-game') renderPlay(container);
    else if (id === 'btn-refresh-game') renderPlay(container);
    else if (id === 'btn-howto') showHowToModal();
    else if (id === 'btn-cancel-cards') {
      if (!window.confirm('Cancel all your cards for this round and refund them?')) return;
      const button = target.closest('button');
      if (button) {
        button.disabled = true;
        button.innerText = 'Refunding...';
      }
      cancelCards()
        .then((result) => {
          if (cachedGame && result.user) cachedGame.user = result.user;
          myCards = [];
          if (cachedGame) cachedGame.cards = [];
          showToast(result.message || 'Cards refunded.', 'success');
          if (playContainer) renderPlay(playContainer);
        })
        .catch((error) => {
          showToast(error?.response?.data?.error || 'Could not refund your cards.', 'error');
          if (button) {
            button.disabled = false;
            button.innerText = 'Cancel & refund';
          }
        });
    } else if (id === 'btn-claim-streak') {
      const button = target.closest('button');
      if (button) {
        button.disabled = true;
        button.innerText = 'Claiming...';
      }
      claimStreak()
        .then((result) => {
          showToast(result.message || 'Streak claimed!', 'success');
          if (cachedGame && result.user) cachedGame.user = result.user;
          if (playContainer) renderPlay(playContainer);
        })
        .catch((error) => {
          showToast(error?.response?.data?.error || 'Could not claim the streak.', 'error');
          if (button) button.disabled = false;
        });
    }
  };

  container.onchange = (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === 'automark-cb') {
      autoMarkEnabled = target.checked;
      localStorage.setItem('joybingo_automark', String(autoMarkEnabled));

      const stateEl = document.getElementById('automark-state');
      if (stateEl) stateEl.textContent = autoMarkEnabled ? 'ON' : 'OFF';

      const toggleEl = document.getElementById('toggle-automark');
      if (toggleEl) toggleEl.classList.toggle('is-on', autoMarkEnabled);

      // Update marks in place instead of re-rendering the whole page.
      // Turning Auto Mode on marks every called number. Turning it off keeps
      // the marks that are already there, so the card never goes blank.
      if (autoMarkEnabled) {
        container.querySelectorAll('.bingo-cell:not(.free)').forEach((cell) => {
          const num = Number(cell.dataset.num);
          cell.classList.toggle('marked', drawnNumbers.has(num));
        });
      }
      autoCallBingo();
    }
  };
};

function startLocalTimer() {
  if (localTimerInterval) return;
  localTimerInterval = setInterval(() => {
    if (document.hidden) return;
    const remainingSeconds = Math.max(0, Math.floor((currentTargetTime - (Date.now() + serverTimeOffset)) / 1000));
    const timerEl = document.getElementById('countdown-timer');
    const progressEl = document.getElementById('countdown-progress');

    if (!timerEl) {
      stopLocalTimer();
      return;
    }

    if (remainingSeconds === 0) {
      timerEl.innerText = 'Starting...';
      timerEl.classList.add('is-starting');
      if (progressEl) progressEl.style.width = '100%';
      timeStuckOnZero += 1000;
      if (timeStuckOnZero === 2000 && playContainer) {
        renderPlay(playContainer);
        timeStuckOnZero = 0;
      }
    } else {
      timeStuckOnZero = 0;
      const m = Math.floor(remainingSeconds / 60).toString().padStart(2, '0');
      const s = (remainingSeconds % 60).toString().padStart(2, '0');
      timerEl.innerText = `${m}:${s}`;
      timerEl.classList.remove('is-starting');
      if (progressEl) {
        const pct = Math.max(
          0,
          Math.min(100, ((currentIntervalSec - remainingSeconds) / currentIntervalSec) * 100)
        );
        progressEl.style.width = `${pct.toFixed(1)}%`;
      }
    }
  }, 1000);
}

function stopLocalTimer() {
  if (localTimerInterval) {
    clearInterval(localTimerInterval);
    localTimerInterval = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && currentTargetTime > 0) startLocalTimer();
});

// ── Socket events (registered exactly once) ─────────────────────────────────

socket.on('prize_pool_updated', (data) => {
  if (!currentGameId || data.gameId === currentGameId) {
    if (cachedGame) cachedGame.prizePool = data.prizePool;
    updateStat('prize', data.prizePool);
  }
});

socket.on('player_count_updated', (data) => {
  if (!currentGameId || data.gameId === currentGameId) {
    if (cachedGame) cachedGame.playerCount = data.playerCount;
    updateStat('players', data.playerCount);
  }
});

socket.on('card_purchased', (data) => {
  if (!currentGameId || data.gameId === currentGameId) {
    takenCardsList.add(data.cardNumber);
    // Taken numbers disappear from the shelf instead of turning into an X.
    // Keep an optimistic "pending" cell: the buyer's own request is still in
    // flight and has to restore it if the purchase fails.
    const cell = document.querySelector(`.select-card-cell[data-num="${data.cardNumber}"]`);
    if (cell && !cell.classList.contains('pending')) cell.remove();
  }
});

socket.on('jackpot_updated', (data) => {
  if (!data || typeof data.amount !== 'number') return;
  if (cachedGame?.jackpot) cachedGame.jackpot.amount = data.amount;
  document.querySelectorAll('#jackpot-amount').forEach((el) => {
    el.textContent = `${money(data.amount)} ETB`;
  });
});

socket.on('winner_ticker', (data) => {
  if (!data?.winners?.length) return;
  cachedWinners = [
    {
      name: data.winners.join(' & '),
      prize: Number(data.prize || 0) + Number(data.jackpot || 0),
      jackpot: Number(data.jackpot || 0) > 0,
      endedAt: data.endedAt || new Date().toISOString()
    },
    ...cachedWinners
  ].slice(0, 10);

  const ticker = document.querySelector('.winners-ticker');
  if (ticker) {
    ticker.outerHTML = renderWinnersTicker();
  } else {
    const liveStrip = document.querySelector('.live-strip');
    if (liveStrip) liveStrip.insertAdjacentHTML('afterend', renderWinnersTicker());
  }
});

socket.on('live_players_updated', (data) => {
  if (!data || typeof data.count !== 'number') return;
  document.querySelectorAll('#live-players').forEach((el) => {
    el.textContent = data.count;
  });
});

socket.on('number_drawn', (data) => {
  if (currentGameId !== data.gameId) return;
  // Reconnects can replay a tick; ignore a number we already have.
  if (drawnNumbers.has(data.number)) return;

  playSound('ballCall');
  drawnNumbers.add(data.number);
  drawnHistory.push(data.number);
  if (cachedGame) cachedGame.drawnNumbers = [...drawnHistory];

  updateStat('called', data.calledCount ?? drawnNumbers.size);
  updateCallerBoard(data.number);

  const historyContainer = document.querySelector('.ball-history');
  if (historyContainer) historyContainer.outerHTML = renderBallHistory();
  else {
    const layout = document.querySelector('.active-game-layout');
    if (layout) layout.insertAdjacentHTML('beforebegin', renderBallHistory());
  }

  if (autoMarkEnabled) {
    document.querySelectorAll(`.bingo-cell[data-num="${data.number}"]`).forEach((cell) => {
      cell.classList.add('marked');
    });
  }

  autoCallBingo();
});

socket.on('game_ended', async (data) => {
  if (currentGameId !== data.gameId) return;

  playSound('bingo');
  stopLocalTimer();

  const myId = cachedGame?.user?.id;
  const isMe = Boolean(myId && (data.winnerIds || []).includes(myId));
  showWinnerCelebration(data, isMe);

  // Refresh the wallet so winnings are visible immediately.
  try {
    const user = await getUser();
    if (cachedGame) cachedGame.user = user;
    updateStat('wallet', totalBalanceOf({ user }));
  } catch {
    // Non-fatal.
  }
});

socket.on('new_game_waiting', (data) => {
  stopLocalTimer();
  currentGameId = data?.gameId || null;
  myCards = [];
  drawnNumbers = new Set();
  drawnHistory = [];
  takenCardsList = new Set();
  timeStuckOnZero = 0;
  lastAutoBingoCount = -1;
  autoBingoPending = false;
  currentTargetTime = data?.startTime ? new Date(data.startTime).getTime() : 0;
  if (data?.serverTime) serverTimeOffset = data.serverTime - Date.now();

  if (cachedGame) {
    cachedGame.id = data.gameId;
    cachedGame.status = 'WAITING';
    cachedGame.startTime = data.startTime;
    cachedGame.drawnNumbers = [];
    cachedGame.prizePool = 0;
    cachedGame.playerCount = 0;
    cachedGame.cards = [];
    cachedGame.takenCardNumbers = [];
  }

  const container = document.getElementById('view-play');
  if (container && container.classList.contains('active') && !document.querySelector('.celebration-overlay')) {
    renderPlay(container);
  }
});

socket.on('game_sync', (data) => {
  if (currentGameId !== data.gameId) return;
  if (data.serverTime) serverTimeOffset = data.serverTime - Date.now();
  currentTargetTime = new Date(data.startTime).getTime();
  startLocalTimer();
});

socket.on('game_started', (data) => {
  if (currentGameId !== data.gameId) return;
  stopLocalTimer();
  showToast('Game has started!', 'success');
  if (cachedGame) cachedGame.status = 'ACTIVE';
  const container = document.getElementById('view-play');
  if (container && container.classList.contains('active')) renderPlay(container);
});

socket.on('connect', () => {
  // Recover from sleep/reconnect by re-fetching authoritative state.
  const container = document.getElementById('view-play');
  if (container && container.classList.contains('active')) renderPlay(container);
});

const showWinnerCelebration = (data, isMe) => {
  const overlay = document.createElement('div');
  overlay.className = 'celebration-overlay';

  const netPrize = parseFloat(data.prize || 0).toFixed(2);
  const jackpotPrize = parseFloat(data.jackpotPrize || 0).toFixed(2);
  const isSplit = data.winners && data.winners.length > 1;
  const splitMessage = isSplit ? `<div class="celebration-split">Split pot with other winners</div>` : '';
  const jackpotMessage =
    Number(jackpotPrize) > 0
      ? `<div class="celebration-jackpot">💎 JACKPOT +${jackpotPrize} ETB</div>`
      : '';

  let titleText = '';
  if (!data.winners || data.winners.length === 0) titleText = `❌ ${data.message || 'Game Ended!'} ❌`;
  else titleText = isMe ? '🎉 YOU WON! 🎉' : `🎉 ${data.winners.join(' & ')} WON! 🎉`;
  // Player names come from Telegram profiles, so escape before inserting HTML.
  titleText = escapeHtml(titleText);

  let winnerCardHtml = '';
  let matchedNumbersHtml = '';
  if (data.winningCard) {
    const drawnSet = new Set(data.drawnNumbers || []);
    winnerCardHtml = renderBingoCard(data.winningCard.gridData, drawnSet, true);
    const matched = [];
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        const num = data.winningCard.gridData[r][c];
        if (num !== 0 && drawnSet.has(num)) matched.push(num);
      }
    }
    matched.sort((a, b) => a - b);
    if (matched.length > 0) {
      matchedNumbersHtml = `<div class="matched-numbers-bar">${matched.slice(-5).join(' • ')}</div>`;
    }
  }

  overlay.innerHTML = `
    <div class="celebration-panel">
      <div class="celebration-title">${titleText}</div>
      ${data.lastDrawnNumber ? `<div class="celebration-last-ball"><span>Last ball</span><span class="recent-ball">${data.lastDrawnNumber}</span></div>` : ''}
      ${winnerCardHtml ? `<div class="celebration-card">${winnerCardHtml}</div>` : ''}
      ${matchedNumbersHtml}
      ${
        data.winners && data.winners.length > 0
          ? `<div class="celebration-prize">
               <span class="prize-label">${isMe ? 'You won' : 'Prize'}</span>
               <span class="prize-amount">${netPrize} ETB</span>
               ${jackpotMessage}
               ${splitMessage}
             </div>`
          : ''
      }
      <button id="btn-close-celebration" class="btn celebration-continue">Continue</button>
    </div>
  `;

  document.body.appendChild(overlay);

  for (let i = 0; i < 26; i++) {
    const confetti = document.createElement('div');
    confetti.className = 'confetti';
    confetti.style.left = Math.random() * 100 + 'vw';
    confetti.style.animationDuration = Math.random() * 3 + 2 + 's';
    confetti.style.animationDelay = Math.random() * 2 + 's';
    overlay.appendChild(confetti);
  }

  const close = () => {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    const container = document.getElementById('view-play');
    if (container && container.classList.contains('active')) renderPlay(container);
  };

  overlay.querySelector('#btn-close-celebration')?.addEventListener('click', close);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  setTimeout(close, 6000);
};

const showHowToModal = () => {
  if (document.getElementById('howto-overlay')) return;
  const overlay = document.createElement('div');
  overlay.id = 'howto-overlay';
  overlay.className = 'howto-overlay';
  overlay.innerHTML = `
    <div class="howto-sheet">
      <div class="howto-head">
        <h3>How to play</h3>
        <button id="btn-howto-close" class="howto-close" aria-label="Close">×</button>
      </div>
      <ol class="howto-steps">
        <li><b>Buy a card.</b> Tap any free number. You can hold up to ${runtimeConfig.maxCardsPerGame || 5} cards in one round.</li>
        <li><b>Mark numbers.</b> Auto Mode marks every called number for you, or tap the cells yourself.</li>
        <li><b>Complete a line.</b> A full row, column, diagonal, or all four corners wins the pot.</li>
        <li><b>Win automatically.</b> The server checks every card after every ball, so you never miss a win.</li>
      </ol>
      <div class="howto-tip">
        <span>💡</span>
        <p>Bonus winnings unlock after ${runtimeConfig.wagerMultiplier || 5}× wagering. Claim your daily streak and invite friends for extra bonus balance.</p>
      </div>
      <button id="btn-howto-ok" class="btn">Got it</button>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelector('#btn-howto-close')?.addEventListener('click', close);
  overlay.querySelector('#btn-howto-ok')?.addEventListener('click', close);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
};

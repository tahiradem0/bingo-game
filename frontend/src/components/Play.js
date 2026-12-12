import { getCurrentGame, getTakenCards, buyCard, callBingo, getConfig, getUser } from '../api.js';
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
let runtimeConfig = { cardPrice: 10, maxCardsPerGame: 2 };
let playContainer = null;
let renderToken = 0;
let isFirstLoad = true;

let localTimerInterval = null;
let currentTargetTime = 0;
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

const totalBalanceOf = (game) =>
  (game?.user?.depositBalance || 0) + (game?.user?.winningBalance || 0) + (game?.user?.welcomeBonus || 0);

export const renderPlay = async (container) => {
  playContainer = container;
  const token = ++renderToken;

  if (isFirstLoad) {
    container.innerHTML = `
      <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; width: 100%;">
        <img src="/logo.png" alt="Relax Bingo" style="width: 200px; margin-bottom: 30px; filter: drop-shadow(0 4px 8px rgba(0,0,0,0.5));" onerror="this.style.display='none'" />
        <div class="progress-container" style="width: 80%; max-width: 300px;">
          <div class="progress-bar">
            <div class="progress-fill" style="width: 100%; background-size: 40px 40px; animation: progressMove 1s linear infinite;"></div>
          </div>
          <div class="progress-text" style="color: white; font-weight: 900; margin-top: 15px; font-size: 1.4rem; text-shadow: 0 3px 6px rgba(0,0,0,0.6);">Loading...</div>
        </div>
      </div>
      <style>
        @keyframes progressMove {
          0% { background-position: 0 0; }
          100% { background-position: 40px 0; }
        }
      </style>
    `;
    isFirstLoad = false;
  }

  try {
    const game = await getCurrentGame();
    if (token !== renderToken) return;

    // /game/current already returns the public settings, so skip the extra
    // /config request (and its CORS round trip) on load.
    runtimeConfig = game.settings || (await getConfig());
    cachedGame = game;

    if (game.status === 'NONE') {
      stopLocalTimer();
      container.innerHTML = `
        ${renderStatsBar(game, totalBalanceOf(game))}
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
  if (game?.serverTime) serverTimeOffset = game.serverTime - Date.now();
  const totalBalance = totalBalanceOf(game);
  const maxCards = runtimeConfig.maxCardsPerGame || game?.settings?.maxCardsPerGame || 2;

  let ui = renderStatsBar(game, totalBalance);

  ui += `
    <div class="controls-row">
      <div class="toggle-container" id="toggle-automark">
        <input type="checkbox" id="automark-cb" ${autoMarkEnabled ? 'checked' : ''} style="accent-color: var(--primary);">
        <label for="automark-cb">Auto Mode <b id="automark-state" style="color: ${autoMarkEnabled ? '#4cd964' : '#ff3b30'};">${autoMarkEnabled ? 'ON' : 'OFF'}</b></label>
      </div>
      ${renderSoundToggle()}
    </div>
  `;

  if (game.status === 'WAITING') {
    let initialTimer = '--:--';
    if (game.startTime) {
      const remainingSeconds = Math.max(
        0,
        Math.floor((new Date(game.startTime).getTime() - (Date.now() + serverTimeOffset)) / 1000)
      );
      const m = Math.floor(remainingSeconds / 60).toString().padStart(2, '0');
      const s = (remainingSeconds % 60).toString().padStart(2, '0');
      initialTimer = `${m}:${s}`;
    }
    const countdownUI = `<div class="countdown" id="countdown-timer" style="font-size: 2.5rem; color: #ffcc00; margin: 10px 0 15px 0; font-weight: 900; text-shadow: 0 0 10px rgba(255, 204, 0, 0.8), 0 4px 0 rgba(0,0,0,0.3); font-variant-numeric: tabular-nums;">${initialTimer}</div>`;

    // Taken numbers are removed from the grid, not shown as black cells.
    const availableNumbers = Array.from({ length: 400 }, (_, i) => i + 1).filter(
      (num) => !takenCardsList.has(num)
    );

    if (myCards.length < maxCards) {
      ui += `
        <div style="background: linear-gradient(145deg, #16213e, #0f3460); border: 2px solid #4a69bd; box-shadow: 0 15px 35px rgba(0,0,0,0.5), inset 0 0 25px rgba(74, 105, 189, 0.3); border-radius: 24px; overflow: hidden; padding: 25px 10px; margin: 0 -10px; text-align: center;">
          <h2 style="color: #ff4757; text-transform: uppercase; font-size: 1.6rem; font-weight: 900; text-shadow: 0 0 15px rgba(255, 71, 87, 0.6); letter-spacing: 1.5px; margin: 0;">Next Game In</h2>
          ${countdownUI}

          <div class="cartel-row">
            ${Array.from({ length: maxCards }).map((_, i) => `
              <div class="cartel-slot ${myCards.length > i ? 'active' : ''}" style="${myCards.length === i ? 'border-color: var(--accent);' : ''}">
                <h3>Cartel ${String.fromCharCode(65 + i)}</h3>
                <p>${myCards.length > i ? 'Card #' + myCards[i].cardNumber : 'Select below'}</p>
              </div>
            `).join('')}
          </div>

          <div style="background: rgba(0,0,0,0.3); border-radius: 12px; padding: 10px 5px; border: 1px solid rgba(255,255,255,0.1);">
            <div class="card-selection-grid">
              ${availableNumbers
                .map((num) => `<div class="select-card-cell available" data-num="${num}">${num}</div>`)
                .join('')}
            </div>
            ${availableNumbers.length === 0 ? '<div style="padding: 12px; color: var(--text-muted);">All cards are taken for this game.</div>' : ''}
          </div>

          <div style="margin-top: 20px; font-size: 0.9rem; color: var(--text-muted);">
            Tap an available card number to buy it immediately.
          </div>
        </div>
      `;
    } else {
      ui += `
        <div class="glass wallet-card">
          <h2>Waiting for game to start...</h2>
          ${countdownUI}
          <p>You have purchased the maximum (${maxCards}) cards.</p>
        </div>
      `;
    }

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
    cell.innerText = 'X';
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
  };

  container.onchange = (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === 'automark-cb') {
      autoMarkEnabled = target.checked;
      localStorage.setItem('joybingo_automark', String(autoMarkEnabled));

      const stateEl = document.getElementById('automark-state');
      if (stateEl) {
        stateEl.textContent = autoMarkEnabled ? 'ON' : 'OFF';
        stateEl.style.color = autoMarkEnabled ? '#4cd964' : '#ff3b30';
      }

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

    if (!timerEl) {
      stopLocalTimer();
      return;
    }

    if (remainingSeconds === 0) {
      timerEl.innerText = 'Starting...';
      timerEl.style.color = '#50e372';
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
      timerEl.style.color = '';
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
    const cell = document.querySelector(`.select-card-cell[data-num="${data.cardNumber}"]`);
    if (cell) {
      cell.classList.remove('available', 'selected');
      cell.classList.add('taken');
      cell.innerText = 'X';
    }
  }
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
  const isSplit = data.winners && data.winners.length > 1;
  const splitMessage = isSplit ? `<div class="celebration-split">Split pot with other winners</div>` : '';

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
               ${splitMessage}
             </div>`
          : ''
      }
      <button id="btn-close-celebration" class="btn celebration-continue">Continue</button>
    </div>
  `;

  document.body.appendChild(overlay);

  for (let i = 0; i < 50; i++) {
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

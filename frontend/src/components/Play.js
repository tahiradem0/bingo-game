import { getCurrentGame, getTakenCards, buyCard, callBingo, previewCard, getConfig, getUser } from '../api.js';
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
let selectedCardNumber = null;
let previewedCard = null;
let autoMarkEnabled = localStorage.getItem('joybingo_automark') !== 'false';
let runtimeConfig = { cardPrice: 10, maxCardsPerGame: 2 };
let playContainer = null;
let renderToken = 0;
let isFirstLoad = true;

let localTimerInterval = null;
let currentTargetTime = 0;
let serverTimeOffset = 0;
let timeStuckOnZero = 0;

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
    const [game, config] = await Promise.all([getCurrentGame(), getConfig()]);
    if (token !== renderToken) return;

    runtimeConfig = config;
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
    selectedCardNumber = null;
    previewedCard = null;

    if (game.serverTime) serverTimeOffset = game.serverTime - Date.now();

    if (game.status === 'WAITING') {
      if (takenCardsList.size === 0) {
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
        <label for="automark-cb">Auto Mode</label>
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
              ${Array.from({ length: 400 }, (_, i) => i + 1).map((num) => {
                const isTaken = takenCardsList.has(num);
                return `<div class="select-card-cell ${isTaken ? 'taken' : 'available'}" data-num="${num}">${isTaken ? 'X' : num}</div>`;
              }).join('')}
            </div>
          </div>

          <div style="margin-top: 20px;">
            <div id="selected-card-text" style="margin-bottom: 15px; font-weight: 800; color: #ffffff; font-size: 1.1rem; text-shadow: 0 2px 4px rgba(0,0,0,0.5);">Selected Card: None</div>
            <div id="card-preview-area"></div>
            <button id="btn-preview" class="btn" style="width: 100%; font-size: 1.3rem; letter-spacing: 1px; text-transform: uppercase; padding: 16px; margin-bottom: 8px;" disabled>Preview Card</button>
            <div id="btn-buy-row" style="display: none;">
              <button id="btn-buy" class="btn" style="width: 48%; font-size: 1rem; padding: 14px; background: linear-gradient(to bottom, #50e372, #34c759); margin-right: 4%;">✓ Accept & Buy</button>
              <button id="btn-decline" class="btn" style="width: 48%; font-size: 1rem; padding: 14px; background: linear-gradient(to bottom, #ff6b6b, #ff3b30);">✗ Decline</button>
            </div>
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
      ui += `<div style="text-align: center; margin: 15px 0 5px; font-weight: bold; color: var(--accent);">Your Cards:</div>`;
      ui += myCards
        .map((card, index) => `<div class="card-container"><div style="text-align: center; color: var(--accent); font-weight: bold; margin-bottom: 5px;">Cartel ${String.fromCharCode(65 + index)}</div>${renderBingoCard(card.gridData, drawnNumbers)}</div>`)
        .join('');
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
      ui += `<div style="text-align: center; margin: 5px 0; font-weight: bold; color: var(--accent);">Your Cards:</div>`;
      ui += myCards
        .map((card, index) => `<div class="card-container"><div style="text-align: center; color: var(--accent); font-weight: bold; margin-bottom: 5px;">Cartel ${String.fromCharCode(65 + index)}</div>${renderBingoCard(card.gridData, autoMarkEnabled ? drawnNumbers : new Set())}</div>`)
        .join('');

      const allDisqualified = myCards.every((card) => card.isDisqualified);
      if (allDisqualified) {
        ui += `<button id="btn-disqualified" class="btn" style="margin-top: 5px; background: #ff3b30; box-shadow: 0 4px 0 #cc2922;">DISQUALIFIED (Skip)</button>`;
      } else {
        ui += `<button id="btn-bingo" class="btn" style="margin-top: 15px; width: 100%; font-size: 1.5rem; letter-spacing: 2px; background: #ff3b30; box-shadow: 0 8px 0 #cc2922; border-color: #ff9500;" disabled>BINGO!</button>`;
        ui += `<div id="bingo-hint" style="text-align: center; color: var(--text-muted); font-size: 0.85rem; margin-top: 8px;">Complete a line to enable BINGO.</div>`;
      }
    }
    ui += `</div></div>`;
  }

  container.innerHTML = ui;
  bindStaticEvents(container);
  attachSoundToggleEvent();
  updateBingoButton();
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

const updateBingoButton = () => {
  const button = document.getElementById('btn-bingo');
  if (!button) return;
  const hint = document.getElementById('bingo-hint');

  const hasBingo = myCards.some((card) => !card.isDisqualified && checkBingoOnCard(card.gridData));
  button.disabled = !hasBingo;
  button.style.opacity = hasBingo ? '1' : '0.45';
  button.style.cursor = hasBingo ? 'pointer' : 'not-allowed';
  if (hint) hint.style.display = hasBingo ? 'none' : 'block';
};

const selectCard = (cell) => {
  const num = Number(cell.dataset.num);
  if (!num || takenCardsList.has(num)) return;

  if (selectedCardNumber) {
    const oldCell = document.querySelector(`.select-card-cell.selected[data-num="${selectedCardNumber}"]`);
    if (oldCell) oldCell.classList.remove('selected');
  }

  selectedCardNumber = num;
  previewedCard = null;
  cell.classList.add('selected');

  const selectedText = document.getElementById('selected-card-text');
  if (selectedText) selectedText.innerText = `Selected Card: #${num}`;

  const previewButton = document.getElementById('btn-preview');
  if (previewButton) {
    previewButton.disabled = false;
    previewButton.innerText = `Preview Card #${num} (optional)`;
    previewButton.style.display = 'block';
  }

  // Buy is available immediately; the preview is optional because the server
  // generates the same deterministic grid either way.
  const buyRow = document.getElementById('btn-buy-row');
  if (buyRow) buyRow.style.display = 'flex';
  const buyButton = document.getElementById('btn-buy');
  if (buyButton) {
    buyButton.disabled = false;
    buyButton.innerText = `✓ Buy #${num} (${runtimeConfig.cardPrice ?? 10} ETB)`;
  }

  const previewArea = document.getElementById('card-preview-area');
  if (previewArea) previewArea.innerHTML = '';
};

const handlePreview = async () => {
  if (!selectedCardNumber) return;
  const previewButton = document.getElementById('btn-preview');
  if (!previewButton) return;
  previewButton.disabled = true;
  previewButton.innerText = 'Loading preview...';

  try {
    const preview = await previewCard(selectedCardNumber);
    previewedCard = preview;
    const previewArea = document.getElementById('card-preview-area');
    if (previewArea) {
      previewArea.innerHTML = `
        <div style="margin: 10px 0; text-align: center; color: var(--accent); font-weight: 700;">Card #${preview.cardNumber} Preview:</div>
        ${renderBingoCard(preview.gridData, new Set())}
      `;
    }
    previewButton.style.display = 'none';
    const buyRow = document.getElementById('btn-buy-row');
    if (buyRow) buyRow.style.display = 'flex';
    const buyButton = document.getElementById('btn-buy');
    if (buyButton) buyButton.innerText = `✓ Buy #${preview.cardNumber} (${runtimeConfig.cardPrice ?? 10} ETB)`;
  } catch (error) {
    showToast(error?.response?.data?.error || 'Failed to preview card', 'error');
    previewButton.disabled = false;
    previewButton.innerText = `Preview Card #${selectedCardNumber}`;
  }
};

const handleBuy = async () => {
  if (!selectedCardNumber) return;
  const numToBuy = selectedCardNumber;
  const buyButton = document.getElementById('btn-buy');
  if (!buyButton || buyButton.disabled) return;

  buyButton.disabled = true;
  buyButton.innerText = 'Buying...';

  try {
    const result = await buyCard(numToBuy);
    playSound('purchase');

    if (result.card) myCards.push(result.card);
    takenCardsList.add(numToBuy);
    if (result.user && cachedGame) cachedGame.user = result.user;

    selectedCardNumber = null;
    previewedCard = null;
    showToast(`Card #${numToBuy} purchased successfully!`, 'success');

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
    buyButton.disabled = false;
    buyButton.innerText = `✓ Buy #${numToBuy} (${runtimeConfig.cardPrice ?? 10} ETB)`;

    if (error?.response?.status === 409) {
      takenCardsList.add(numToBuy);
      if (playContainer) renderPlay(playContainer);
    }
  }
};

const handleBingo = async () => {
  const button = document.getElementById('btn-bingo');
  if (!button || button.disabled) return;

  button.disabled = true;
  button.innerText = 'Checking...';

  try {
    await callBingo();
    button.innerText = 'Validating ties...';
    button.style.background = '#ffcc00';
    button.style.boxShadow = '0 4px 0 #cc9900';
    button.style.color = '#000';
  } catch (error) {
    const message = error?.response?.data?.error || 'Invalid BINGO call';
    showToast(message, 'error');
    button.disabled = false;
    button.innerText = 'BINGO!';
    if (error?.response?.data?.code === 'FALSE_BINGO' && playContainer) {
      renderPlay(playContainer);
    }
  }
};

const bindStaticEvents = (container) => {
  // Single delegated click handler per render (replaces hundreds of listeners).
  container.onclick = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const selectCell = target.closest('.select-card-cell');
    if (selectCell && !selectCell.classList.contains('taken')) {
      selectCard(selectCell);
      return;
    }

    const bingoCell = target.closest('.bingo-cell');
    if (bingoCell && !autoMarkEnabled && !bingoCell.classList.contains('free')) {
      const num = Number(bingoCell.dataset.num);
      if (drawnNumbers.has(num)) {
        bingoCell.classList.toggle('marked');
        updateBingoButton();
      } else {
        showToast('That number has not been drawn yet!', 'warning');
      }
      return;
    }

    const id = target.closest('button')?.id;
    if (!id) return;

    if (id === 'btn-preview') handlePreview();
    else if (id === 'btn-buy') handleBuy();
    else if (id === 'btn-decline') {
      selectedCardNumber = null;
      previewedCard = null;
      document.querySelectorAll('.select-card-cell.selected').forEach((cell) => cell.classList.remove('selected'));
      const selectedText = document.getElementById('selected-card-text');
      if (selectedText) selectedText.innerText = 'Selected Card: None';
      const previewArea = document.getElementById('card-preview-area');
      if (previewArea) previewArea.innerHTML = '';
      const buyRow = document.getElementById('btn-buy-row');
      if (buyRow) buyRow.style.display = 'none';
      const previewButton = document.getElementById('btn-preview');
      if (previewButton) {
        previewButton.style.display = 'block';
        previewButton.disabled = true;
        previewButton.innerText = 'Preview Card';
      }
      showToast('Card selection cleared.', 'info');
    } else if (id === 'btn-bingo') handleBingo();
    else if (id === 'btn-disqualified') {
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

      // Update marks in place instead of re-rendering the whole page.
      container.querySelectorAll('.bingo-cell:not(.free)').forEach((cell) => {
        const num = Number(cell.dataset.num);
        cell.classList.toggle('marked', autoMarkEnabled && drawnNumbers.has(num));
      });
      updateBingoButton();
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
    if (selectedCardNumber === data.cardNumber) {
      selectedCardNumber = null;
      const selectedText = document.getElementById('selected-card-text');
      if (selectedText) selectedText.innerText = 'Selected Card: None';
      const buyRow = document.getElementById('btn-buy-row');
      if (buyRow) buyRow.style.display = 'none';
      const previewButton = document.getElementById('btn-preview');
      if (previewButton) previewButton.disabled = true;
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

  updateBingoButton();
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
  selectedCardNumber = null;
  previewedCard = null;
  timeStuckOnZero = 0;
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
  const splitMessage = isSplit
    ? `<div style="color: #ffcc00; font-size: 1.2rem; font-weight: bold; margin-bottom: 10px;">(Split pot with other winners!)</div>`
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
    <div class="celebration-title" style="font-size: 2.5rem; margin-top: 20px;">${titleText}</div>
    ${data.lastDrawnNumber ? `<div class="recent-ball" style="margin: 5px; width: 50px; height: 50px; font-size: 1.2rem;">${data.lastDrawnNumber}</div>` : ''}
    ${winnerCardHtml}
    ${matchedNumbersHtml}
    ${
      data.winners && data.winners.length > 0
        ? `<div class="celebration-box" style="padding: 15px; margin-top: 15px;">
             ${splitMessage}
             <div style="font-size: 2rem; font-weight: 900; color: #fff; text-shadow: 0 4px 10px rgba(0,0,0,0.5);">${netPrize} ETB</div>
           </div>`
        : ''
    }
    <button id="btn-close-celebration" class="btn" style="margin-top: 15px; width: 70%;">Continue</button>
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

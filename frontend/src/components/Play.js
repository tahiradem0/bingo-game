import { getCurrentGame, buyCard, callBingo, getTakenCards, previewCard } from '../api.js';
import { socket } from '../socket.js';
import { showToast } from '../utils.js';
import { renderCallerBoard, updateCallerBoard } from './CallerBoard.js';
import { renderStatsBar, updateStat } from './StatsBar.js';
import { playSound, renderSoundToggle, attachSoundToggleEvent } from './SoundManager.js';

let currentGameId = null;
let cachedGame = null;
let myCards = []; // Array of cards
let drawnNumbers = new Set();
let drawnHistory = []; // Array of drawn numbers in order
let takenCardsList = new Set();
let selectedCardNumber = null;
let iAmWinner = false;
let autoMarkEnabled = localStorage.getItem('joybingo_automark') !== 'false';
let activeCardIndex = 0; // For switching between Card A / Card B
let previewedCard = null; // { cardNumber, gridData } — card being previewed before purchase

export const renderBingoCard = (cardData, drawnSet, isWinnerDisplay = false) => {
  const letters = ['B', 'I', 'N', 'G', 'O'];
  
  let html = `<div class="bingo-card ${isWinnerDisplay ? 'winner-card-display' : ''}">
    <div class="bingo-header">
      ${letters.map(l => `<span>${l}</span>`).join('')}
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

      html += `<div class="${classes}" id="cell-${num}" data-num="${num}">${isFree ? '★' : num}</div>`;
    }
  }

  html += `</div></div>`;
  return html;
};

let isFirstLoad = true;

socket.off('prize_pool_updated');
socket.off('player_count_updated');
socket.off('number_drawn');
socket.off('game_ended');
socket.off('game_sync');
socket.off('game_started');
socket.off('card_purchased');
socket.off('new_game_waiting');

export const renderPlay = async (container) => {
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
    cachedGame = game;
    
    if (game.status === 'NONE') {
      const totalBalance = (game?.user?.depositBalance || 0) + (game?.user?.winningBalance || 0) + (game?.user?.welcomeBonus || 0);
      container.innerHTML = `
        ${renderStatsBar(game, totalBalance)}
        <div class="glass wallet-card">
          <h2>${game.message}</h2>
        </div>
      `;
      return;
    }

    currentGameId = game.id;
    drawnNumbers = new Set(game.drawnNumbers);
    drawnHistory = game.drawnNumbers || [];
    myCards = game.cards || [];
    if (myCards.length > 0 && activeCardIndex >= myCards.length) activeCardIndex = 0;

    if (game.status === 'WAITING') {
       const takenArray = await getTakenCards();
       takenCardsList = new Set(takenArray);
       selectedCardNumber = null;
       
       if (game.startTime) {
         currentTargetTime = new Date(game.startTime).getTime();
         startLocalTimer();
       }
    }

    updatePlayUI(container, game);

  } catch (e) {
    container.innerHTML = `
      <div class="glass wallet-card" style="text-align: center; border: 2px solid #ff3b30;">
        <h2 style="color: #ff3b30; margin-bottom: 10px;">Connection Error</h2>
        <p style="margin-bottom: 20px;">${e.message || 'The server might be restarting. Please try again.'}</p>
        <button id="btn-retry-game" class="btn">Retry Connection</button>
      </div>
    `;
    setTimeout(() => {
      const btnRetry = document.getElementById('btn-retry-game');
      if (btnRetry) btnRetry.addEventListener('click', () => renderPlay(container));
    }, 0);
  }
};
let serverTimeOffset = 0;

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
  const lastBalls = drawnHistory.slice(-5).reverse(); // Last 5 balls, newest first
  let html = `<div class="ball-history">`;
  lastBalls.forEach((num, index) => {
    html += `<div class="ball-history-item recent-${index} ${getBallColClass(num)}" title="${formatBingoNumber(num)}">${num}</div>`;
  });
  html += `</div>`;
  return html;
};

const updatePlayUI = (container, game) => {
  if (game?.serverTime) {
    serverTimeOffset = game.serverTime - Date.now();
  }
  const totalBalance = (game?.user?.depositBalance || 0) + (game?.user?.winningBalance || 0) + (game?.user?.welcomeBonus || 0);
  const maxCards = game?.settings?.maxCardsPerGame || 2;
  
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
      const remainingSeconds = Math.max(0, Math.floor((new Date(game.startTime).getTime() - (Date.now() + serverTimeOffset)) / 1000));
      const m = Math.floor(remainingSeconds / 60).toString().padStart(2, '0');
      const s = (remainingSeconds % 60).toString().padStart(2, '0');
      initialTimer = `${m}:${s}`;
    }
    const countdownUI = `<div class="countdown" id="countdown-timer" style="font-size: 2.5rem; color: #ffcc00; margin: 10px 0 15px 0; font-weight: 900; text-shadow: 0 0 10px rgba(255, 204, 0, 0.8), 0 4px 0 rgba(0,0,0,0.3); font-variant-numeric: tabular-nums;">${initialTimer}</div>`;
    
    // Check if player can buy more cards
    if (myCards.length < maxCards) {
      ui += `
        <div style="background: linear-gradient(145deg, #16213e, #0f3460); border: 2px solid #4a69bd; box-shadow: 0 15px 35px rgba(0,0,0,0.5), inset 0 0 25px rgba(74, 105, 189, 0.3); border-radius: 24px; overflow: hidden; padding: 25px 10px; margin: 0 -10px; text-align: center;">
          <h2 style="color: #ff4757; text-transform: uppercase; font-size: 1.6rem; font-weight: 900; text-shadow: 0 0 15px rgba(255, 71, 87, 0.6); letter-spacing: 1.5px; margin: 0;">Next Game In</h2>
          ${countdownUI}
          
          <div class="cartel-row">
            ${Array.from({length: maxCards}).map((_, i) => `
              <div class="cartel-slot ${myCards.length > i ? 'active' : ''}" style="${myCards.length === i ? 'border-color: var(--accent);' : ''}">
                <h3>Cartel ${String.fromCharCode(65+i)}</h3>
                <p>${myCards.length > i ? 'Card #' + myCards[i].cardNumber : 'Select below'}</p>
              </div>
            `).join('')}
          </div>

          <div style="background: rgba(0,0,0,0.3); border-radius: 12px; padding: 10px 5px; border: 1px solid rgba(255,255,255,0.1);">
            <div class="card-selection-grid">
              ${Array.from({ length: 400 }, (_, i) => i + 1).map(num => {
                 const isTaken = takenCardsList.has(num);
                 return `<div class="select-card-cell ${isTaken ? 'taken' : 'available'}" id="select-card-${num}" data-num="${num}">${isTaken ? 'X' : num}</div>`;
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
    
    // Show card previews for already purchased cards in WAITING state!
    if (myCards.length > 0) {
      ui += `<div style="text-align: center; margin: 15px 0 5px; font-weight: bold; color: var(--accent);">Your Cards:</div>`;
      ui += myCards.map((c, i) => `<div class="card-container" id="card-container-${i}"><div style="text-align: center; color: var(--accent); font-weight: bold; margin-bottom: 5px;">Cartel ${String.fromCharCode(65+i)}</div>${renderBingoCard(c.gridData, drawnNumbers)}</div>`).join('');
    }
  } else if (game.status === 'ACTIVE') {
    ui += renderBallHistory();

    ui += `<div class="active-game-layout">`;
    
    // Left Panel (Caller Board)
    ui += `<div class="left-panel">`;
    ui += renderCallerBoard(drawnNumbers);
    ui += `</div>`;

    // Right Panel (Cards / Spectator)
    ui += `<div class="right-panel">`;
    if (myCards.length === 0) {
      let specName = 'Spectator';
      if (game.user?.username) {
        specName = '@' + game.user.username;
      } else if (game.user?.firstName) {
        specName = game.user.firstName;
      }
      ui += `
        <div class="glass wallet-card spectator-message" style="border: 2px solid var(--accent); text-align: center; overflow: hidden;">
          <h3 style="color: var(--accent); margin-bottom: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; width: 100%; display: block;" title="${specName}">${specName}</h3>
          <h2>WAIT UNTIL THIS GAME ENDS</h2>
          <p style="color: #4cd964; font-weight: bold; margin-top: 10px;">You'll join the next round.</p>
        </div>
      `;
    } else {
      // Auto-mark check for all cards
      ui += `<div style="text-align: center; margin: 5px 0; font-weight: bold; color: var(--accent);">Your Cards:</div>`;
      ui += myCards.map((c, i) => {
         let drawnSet = drawnNumbers;
         if (!autoMarkEnabled) {
             drawnSet = new Set();
         }
         return `<div class="card-container" id="card-container-${i}"><div style="text-align: center; color: var(--accent); font-weight: bold; margin-bottom: 5px;">Cartel ${String.fromCharCode(65+i)}</div>${renderBingoCard(c.gridData, drawnSet)}</div>`;
      }).join('');
      
      const allDisqualified = myCards.every(c => c.isDisqualified);
      if (allDisqualified) {
        ui += `<button id="btn-disqualified" class="btn" style="margin-top: 5px; background: #ff3b30; box-shadow: 0 4px 0 #cc2922;">DISQUALIFIED (Skip)</button>`;
      } else {
        ui += `<button id="btn-bingo" class="btn" style="margin-top: 15px; width: 100%; font-size: 1.5rem; letter-spacing: 2px; background: #ff3b30; box-shadow: 0 8px 0 #cc2922; border-color: #ff9500;">BINGO!</button>`;
      }
    }
    ui += `</div>`; // End right-panel
    ui += `</div>`; // End active-game-layout
  }

  container.innerHTML = ui;
  attachEvents(container);
  attachSoundToggleEvent();
};

const attachEvents = (container) => {
  // Auto Mark Toggle
  const amToggle = document.getElementById('automark-cb');
  if (amToggle) {
    amToggle.addEventListener('change', (e) => {
      autoMarkEnabled = e.target.checked;
      localStorage.setItem('joybingo_automark', autoMarkEnabled);
      // Re-render to apply auto-marks or clear them
      renderPlay(container);
    });
  }

  // Card Tabs
  // Card tabs have been removed for a vertical layout.

  // Manual Marking Logic
  if (!autoMarkEnabled) {
    const bingoCells = container.querySelectorAll('.bingo-cell:not(.free)');
    bingoCells.forEach(cell => {
      cell.addEventListener('click', (e) => {
        const num = parseInt(e.target.dataset.num);
        if (drawnNumbers.has(num)) {
          e.target.classList.toggle('marked');
        } else {
          showToast('That number has not been drawn yet!', 'warning');
        }
      });
    });
  }

  const cells = container.querySelectorAll('.select-card-cell.available');
  cells.forEach(cell => {
    cell.addEventListener('click', (e) => {
      const num = parseInt(e.target.dataset.num);
      if (takenCardsList.has(num)) return; 

      if (selectedCardNumber === num) {
        e.target.classList.remove('selected');
        selectedCardNumber = null;
        previewedCard = null;
        document.getElementById('selected-card-text').innerText = `Selected Card: None`;
        const btnPreview = document.getElementById('btn-preview');
        if (btnPreview) { btnPreview.disabled = true; btnPreview.innerText = 'Preview Card'; }
        const buyRow = document.getElementById('btn-buy-row');
        if (buyRow) buyRow.style.display = 'none';
        const previewArea = document.getElementById('card-preview-area');
        if (previewArea) previewArea.innerHTML = '';
        return;
      }

      if (selectedCardNumber) {
        const oldCell = document.getElementById(`select-card-${selectedCardNumber}`);
        if (oldCell) oldCell.classList.remove('selected');
      }

      selectedCardNumber = num;
      previewedCard = null;
      e.target.classList.add('selected');
      
      document.getElementById('selected-card-text').innerText = `Selected Card: #${num}`;
      
      const btnPreview = document.getElementById('btn-preview');
      if (btnPreview) {
        btnPreview.disabled = false;
        btnPreview.innerText = `Preview Card #${num}`;
      }
      const buyRow = document.getElementById('btn-buy-row');
      if (buyRow) buyRow.style.display = 'none';
      const previewArea = document.getElementById('card-preview-area');
      if (previewArea) previewArea.innerHTML = '';
    });
  });

  // Preview Button
  const btnPreview = document.getElementById('btn-preview');
  if (btnPreview) {
    btnPreview.addEventListener('click', async () => {
      if (!selectedCardNumber) return;
      btnPreview.disabled = true;
      btnPreview.innerText = 'Loading preview...';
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
        btnPreview.style.display = 'none';
        const buyRow = document.getElementById('btn-buy-row');
        if (buyRow) buyRow.style.display = 'flex';
        const btnBuy = document.getElementById('btn-buy');
        if (btnBuy) {
          btnBuy.innerText = `✓ Buy #${preview.cardNumber} (10 ETB)`;
        }
      } catch (e) {
        showToast(e.response?.data?.error || 'Failed to preview card', 'error');
        btnPreview.disabled = false;
        btnPreview.innerText = `Preview Card #${selectedCardNumber}`;
      }
    });
  }

  // Decline Button
  const btnDecline = document.getElementById('btn-decline');
  if (btnDecline) {
    btnDecline.addEventListener('click', () => {
      previewedCard = null;
      const previewArea = document.getElementById('card-preview-area');
      if (previewArea) previewArea.innerHTML = '';
      const buyRow = document.getElementById('btn-buy-row');
      if (buyRow) buyRow.style.display = 'none';
      const btnPrev = document.getElementById('btn-preview');
      if (btnPrev) {
        btnPrev.style.display = 'block';
        btnPrev.disabled = false;
        btnPrev.innerText = `Preview Card #${selectedCardNumber}`;
      }
      showToast('Card declined. You can preview a different card.', 'info');
    });
  }

  const btnBuy = document.getElementById('btn-buy');
  if (btnBuy) {
    btnBuy.addEventListener('click', async () => {
      if (!selectedCardNumber) return;
      const numToBuy = selectedCardNumber;
      btnBuy.disabled = true;
      btnBuy.innerText = 'Buying...';
      try {
        const buyRes = await buyCard(numToBuy);
        playSound('purchase');
        if (buyRes.card) {
          myCards.push(buyRes.card);
          takenCardsList.add(buyRes.card.cardNumber);
        } else {
          myCards.push(buyRes);
          takenCardsList.add(buyRes.cardNumber);
        }
        
        if (buyRes.user && cachedGame) {
           cachedGame.user = buyRes.user;
        }
        
        previewedCard = null;
        selectedCardNumber = null;
        showToast(`Card #${numToBuy} purchased successfully!`, 'success');
        renderPlay(container);
      } catch (e) {
        showToast(e.response?.data?.error || 'Failed to buy card', 'error');
        btnBuy.disabled = false;
        btnBuy.innerText = `✓ Buy #${numToBuy} (10 ETB)`;
        if (e.response?.status === 400) {
           const takenArray = await getTakenCards();
           takenCardsList = new Set(takenArray);
           renderPlay(container);
        }
      }
    });
  }

  const btnDisqualified = document.getElementById('btn-disqualified');
  if (btnDisqualified) {
    btnDisqualified.addEventListener('click', () => {
      // Clear their cards locally so they become a spectator
      myCards = [];
      if (cachedGame) {
         cachedGame.cards = [];
      }
      showToast('Skipping the rest of this game...', 'info');
      updatePlayUI(container, cachedGame);
    });
  }

  const btnBingo = document.getElementById('btn-bingo');
  if (btnBingo) {
    btnBingo.addEventListener('click', async () => {
      btnBingo.disabled = true;
      const originalText = btnBingo.innerText;
      btnBingo.innerText = 'Checking...';
      
      try {
        await callBingo();
        iAmWinner = true; 
        btnBingo.innerText = 'Validating Ties...';
        btnBingo.style.background = '#ffcc00';
        btnBingo.style.boxShadow = '0 4px 0 #cc9900';
        btnBingo.style.color = '#000';
      } catch (e) {
        const errorMsg = e.response?.data?.error || 'Invalid Bingo';
        showToast(errorMsg, 'error');
        btnBingo.disabled = false;
        btnBingo.innerText = originalText;
        
        // If they were disqualified, re-render to show disqualified button
        if (e.response?.status === 400 && errorMsg.includes('disqualified')) {
           renderPlay(document.getElementById('view-play'));
        }
      }
    });
  }
};

function checkBingoLocallyAllCards() {
  for (let i = 0; i < myCards.length; i++) {
    if (checkBingoLocally(myCards[i].gridData, i)) return true;
  }
  return false;
}

function checkBingoLocally(grid, cardIndex) {
  const container = document.getElementById(`card-container-${cardIndex}`);
  if (!container) return false;
  
  const visuallyMarked = new Set();
  container.querySelectorAll('.bingo-cell.marked').forEach(cell => {
    const text = cell.innerText;
    if (text !== '★') visuallyMarked.add(parseInt(text));
  });
  visuallyMarked.add(0);

  for (let r = 0; r < 5; r++) if (grid[r].every(num => visuallyMarked.has(num))) return true;
  for (let c = 0; c < 5; c++) {
    let colMatch = true;
    for (let r = 0; r < 5; r++) if (!visuallyMarked.has(grid[r][c])) { colMatch = false; break; }
    if (colMatch) return true;
  }
  let diag1 = true, diag2 = true;
  for (let i = 0; i < 5; i++) {
    if (!visuallyMarked.has(grid[i][i])) diag1 = false;
    if (!visuallyMarked.has(grid[i][4 - i])) diag2 = false;
  }
  if (diag1 || diag2) return true;
  if (visuallyMarked.has(grid[0][0]) && visuallyMarked.has(grid[0][4]) && visuallyMarked.has(grid[4][0]) && visuallyMarked.has(grid[4][4])) return true;
  return false;
}

// Socket events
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
    const cell = document.getElementById(`select-card-${data.cardNumber}`);
    if (cell) {
      cell.classList.remove('available');
      cell.classList.add('taken');
      cell.innerText = 'X';
    }
  }
});

socket.on('number_drawn', (data) => {
  if (currentGameId === data.gameId) {
    playSound('ballCall');
    
    if (data.drawnNumbers) {
      drawnHistory = data.drawnNumbers;
      if (cachedGame) cachedGame.drawnNumbers = data.drawnNumbers;
      data.drawnNumbers.forEach(num => drawnNumbers.add(num));
    } else {
      drawnHistory.push(data.number);
      if (cachedGame) cachedGame.drawnNumbers.push(data.number);
      drawnNumbers.add(data.number);
    }
    
    updateStat('called', data.calledCount || drawnNumbers.size);
    updateCallerBoard(data.number);

    // Refresh UI specifically instead of full re-render
    const historyContainer = document.querySelector('.ball-history');
    if (historyContainer) {
      historyContainer.outerHTML = renderBallHistory();
    } else {
      const layout = document.querySelector('.active-game-layout');
      if (layout) layout.insertAdjacentHTML('beforebegin', renderBallHistory());
    }

    if (autoMarkEnabled) {
      const cells = document.querySelectorAll(`.bingo-cell[data-num="${data.number}"]`);
      cells.forEach(cell => cell.classList.add('marked'));
    }
  }
});

socket.on('game_ended', (data) => {
  if (currentGameId === data.gameId) {
    playSound('bingo');
    if (iAmWinner) {
      showWinnerCelebration(data, true);
    } else {
      showWinnerCelebration(data, false);
    }
  }
});

socket.on('new_game_waiting', (data) => {
  currentGameId = data.gameId;
  myCards = [];
  drawnNumbers = new Set();
  drawnHistory = [];
  takenCardsList = new Set();
  selectedCardNumber = null;
  iAmWinner = false;
  
  if (data.serverTime) serverTimeOffset = data.serverTime - Date.now();
  currentTargetTime = new Date(data.startTime).getTime();
  
  if (cachedGame) {
    cachedGame.id = data.gameId;
    cachedGame.status = 'WAITING';
    cachedGame.startTime = data.startTime;
    cachedGame.drawnNumbers = [];
    cachedGame.prizePool = 0;
    cachedGame.playerCount = 0;
  }
  
  startLocalTimer();
  
  // Only auto-render if the celebration is NOT currently showing
  if (!document.querySelector('.celebration-overlay')) {
     const container = document.getElementById('view-play');
     if (container && container.classList.contains('active')) {
       renderPlay(container);
     }
  }
});

let localTimerInterval = null;
let currentTargetTime = 0;
let timeStuckOnZero = 0;

function startLocalTimer() {
  if (!localTimerInterval) {
    localTimerInterval = setInterval(() => {
      const remainingSeconds = Math.max(0, Math.floor((currentTargetTime - (Date.now() + serverTimeOffset)) / 1000));
      const timerEl = document.getElementById('countdown-timer');
      
      if (timerEl) {
        if (remainingSeconds === 0) {
          timerEl.innerText = 'Starting...';
          timerEl.style.fontSize = '2.5rem';
          timerEl.style.color = '#50e372';
          
          timeStuckOnZero += 100;
          // If stuck on Starting for more than 2 seconds, Render is probably asleep! Wake it up.
          if (timeStuckOnZero === 2000) {
            fetch(import.meta.env.VITE_API_URL ? import.meta.env.VITE_API_URL + '/api/game/current' : '/api/game/current').catch(e => console.error(e));
          }
        } else {
          timeStuckOnZero = 0;
          const m = Math.floor(remainingSeconds / 60).toString().padStart(2, '0');
          const s = (remainingSeconds % 60).toString().padStart(2, '0');
          timerEl.innerText = `${m}:${s}`;
          timerEl.style.fontSize = ''; // Reset
          timerEl.style.color = ''; // Reset
        }
        
        const btnBuy = document.getElementById('btn-buy');
        if (btnBuy && btnBuy.innerText !== 'Purchasing...') {
          if (remainingSeconds === 0) {
            btnBuy.innerText = 'Wake Server & Buy';
          } else {
            btnBuy.innerText = '✓ Accept & Buy';
          }
          // Intentionally do NOT disable the button so players can wake Render up manually if needed
          btnBuy.disabled = false;
        }
      } else {
        clearInterval(localTimerInterval);
        localTimerInterval = null;
      }
    }, 100);
  }
}

socket.on('game_sync', (data) => {
  if (currentGameId === data.gameId) {
    if (data.serverTime) serverTimeOffset = data.serverTime - Date.now();
    currentTargetTime = new Date(data.startTime).getTime();
    startLocalTimer();
  }
});

socket.on('game_started', (data) => {
  if (currentGameId === data.gameId) {
    // Clear the local countdown timer immediately
    if (localTimerInterval) {
      clearInterval(localTimerInterval);
      localTimerInterval = null;
    }
    showToast('Game has started!', 'success');
    // Update cached game status and re-render immediately
    if (cachedGame) cachedGame.status = 'ACTIVE';
    const container = document.getElementById('view-play');
    if (container && container.classList.contains('active')) {
      renderPlay(container);
    }
  }
});

socket.on('card_purchased', (data) => {
  if (currentGameId === data.gameId) {
     takenCardsList.add(data.cardNumber);
     const cell = document.getElementById(`select-card-${data.cardNumber}`);
     if (cell) {
        cell.classList.remove('available', 'selected');
        cell.classList.add('taken');
        cell.innerText = 'X';
        if (selectedCardNumber === data.cardNumber) {
           selectedCardNumber = null;
           const btnBuy = document.getElementById('btn-buy');
           if (btnBuy) {
             btnBuy.disabled = true;
             btnBuy.innerText = 'Buy Card (10 ETB)';
             document.getElementById('selected-card-text').innerText = 'Selected Card: None';
           }
        }
     }
  }
});

socket.on('new_game_waiting', (data) => {
  // Clear local timer
  if (localTimerInterval) {
    clearInterval(localTimerInterval);
    localTimerInterval = null;
  }
  
  currentGameId = data?.gameId || null;
  myCards = [];
  drawnNumbers = new Set();
  drawnHistory = [];
  takenCardsList = new Set();
  selectedCardNumber = null;
  previewedCard = null;
  iAmWinner = false;
  activeCardIndex = 0;
  
  // Update server time offset if provided
  if (data?.serverTime) {
    serverTimeOffset = data.serverTime - Date.now();
  }
  
  // If server sent startTime, cache it for immediate countdown
  if (data?.startTime && cachedGame) {
    cachedGame.startTime = data.startTime;
    cachedGame.status = 'WAITING';
    cachedGame.id = data.gameId;
    cachedGame.drawnNumbers = [];
    cachedGame.prizePool = 0;
    cachedGame.playerCount = 0;
  }
  
  const container = document.getElementById('view-play');
  if (container && container.classList.contains('active')) {
    renderPlay(container);
  }
});

// Winner Celebration Function
const showWinnerCelebration = (data, isMe) => {
  const overlay = document.createElement('div');
  overlay.className = 'celebration-overlay';
  
  const netPrize = parseFloat(data.prize).toFixed(2);
  const isSplit = data.winners && data.winners.length > 1;
  const splitMsg = isSplit ? `<div style="color: #ffcc00; font-size: 1.2rem; font-weight: bold; margin-bottom: 10px;">(Split Pot With Other Winners!)</div>` : '';
  
  let titleText = '';
  if (!data.winners || data.winners.length === 0) {
    titleText = `❌ ${data.message || 'Game Ended!'} ❌`;
  } else {
    titleText = isMe ? '🎉 YOU WON! 🎉' : `🎉 ${data.winners.join(' & ')} WON! 🎉`;
  }
  
  let winnerCardHtml = '';
  let matchedNumbersHtml = '';
  
  if (data.winningCard) {
    const dSet = new Set(data.drawnNumbers || []);
    winnerCardHtml = renderBingoCard(data.winningCard.gridData, dSet, true);
    
    // Calculate matched numbers
    const matched = [];
    for (let r=0; r<5; r++) {
      for (let c=0; c<5; c++) {
        const num = data.winningCard.gridData[r][c];
        if (num !== 0 && dSet.has(num)) matched.push(num);
      }
    }
    // Sort and show top 5 matches
    matched.sort((a,b) => a-b);
    if (matched.length > 0) {
      matchedNumbersHtml = `<div class="matched-numbers-bar">${matched.slice(-5).join(' • ')}</div>`;
    }
  }

  overlay.innerHTML = `
    <div class="celebration-title" style="font-size: 2.5rem; margin-top: 20px;">${titleText}</div>
    ${data.lastDrawnNumber ? `<div class="recent-ball" style="margin: 5px; width: 50px; height: 50px; font-size: 1.2rem;">${data.lastDrawnNumber}</div>` : ''}
    ${winnerCardHtml}
    ${matchedNumbersHtml}
    ${data.winners && data.winners.length > 0 ? `
      <div class="celebration-box" style="padding: 15px; margin-top: 15px;">
        ${splitMsg}
        <div style="font-size: 2rem; font-weight: 900; color: #fff; text-shadow: 0 4px 10px rgba(0,0,0,0.5);">${netPrize} ETB</div>
      </div>
    ` : ''}
    <div style="margin-top: 15px; font-size: 1rem; opacity: 0.8; animation: fadeIn 1s infinite alternate;">Next game starting soon...</div>
  `;
  
  document.body.appendChild(overlay);
  
  for (let i = 0; i < 50; i++) {
    const confetti = document.createElement('div');
    confetti.className = 'confetti';
    confetti.style.left = Math.random() * 100 + 'vw';
    confetti.style.animationDuration = (Math.random() * 3 + 2) + 's';
    confetti.style.animationDelay = Math.random() * 2 + 's';
    overlay.appendChild(confetti);
  }
  
  setTimeout(async () => {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    const container = document.getElementById('view-play');
    if (container && container.classList.contains('active')) renderPlay(container);
  }, 7000);
};

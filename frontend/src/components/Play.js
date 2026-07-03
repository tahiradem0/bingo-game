import { getCurrentGame, buyCard, callBingo, getTakenCards } from '../api.js';
import { socket } from '../socket.js';
import { showToast } from '../utils.js';

let currentGameId = null;
let myCard = null;
let drawnNumbers = new Set();
let takenCardsList = new Set();
let selectedCardNumber = null;

export const renderBingoCard = (cardData, drawnSet) => {
  const letters = ['B', 'I', 'N', 'G', 'O'];
  
  let html = `<div class="bingo-card">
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

      html += `<div class="${classes}" id="cell-${num}">${isFree ? '★' : num}</div>`;
    }
  }

  html += `</div></div>`;
  return html;
};

let isFirstLoad = true;

// Issue #4: Track listener registration to prevent stacking
let listenersRegistered = false;

export const renderPlay = async (container) => {
  if (!isFirstLoad) {
    container.innerHTML = `
      <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; width: 100%;">
        <img src="/logo.png" alt="Joy Bingo" style="width: 200px; margin-bottom: 30px; filter: drop-shadow(0 4px 8px rgba(0,0,0,0.5));" onerror="this.style.display='none'" />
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
  }
  isFirstLoad = false;
  
  try {
    const game = await getCurrentGame();
    
    if (game.status === 'NONE') {
      container.innerHTML = `
        <h1>Joy Bingo</h1>
        <div class="glass wallet-card">
          <h2>${game.message}</h2>
        </div>
      `;
      return;
    }

    // Issue #3: Always reset state when loading a new game
    currentGameId = game.id;
    drawnNumbers = new Set(game.drawnNumbers);
    myCard = game.cards && game.cards.length > 0 ? game.cards[0] : null;

    if (game.status === 'WAITING' && !myCard) {
       const takenArray = await getTakenCards();
       takenCardsList = new Set(takenArray);
       selectedCardNumber = null;
    }

    updatePlayUI(container, game);

    // Issue #4: Register socket listeners only once
    if (!listenersRegistered) {
      registerSocketListeners();
      listenersRegistered = true;
    }

  } catch (e) {
    container.innerHTML = `
      <div class="glass wallet-card" style="text-align: center; border: 2px solid #ff3b30;">
        <h2 style="color: #ff3b30; margin-bottom: 10px;">Connection Error</h2>
        <p style="margin-bottom: 20px;">The server might be restarting. Please try again.</p>
        <button id="btn-retry-game" class="btn">Retry Connection</button>
      </div>
    `;
    setTimeout(() => {
      const btnRetry = document.getElementById('btn-retry-game');
      if (btnRetry) btnRetry.addEventListener('click', () => renderPlay(container));
    }, 0);
  }
};

const updatePlayUI = (container, game) => {
  if (!game || game.status === 'NONE') {
    container.innerHTML = `
      <h1>Joy Bingo</h1>
      <div class="glass wallet-card">
        <h2>${game?.message || 'No active game right now.'}</h2>
      </div>
    `;
    return;
  }

  let ui = `<h1>Joy Bingo</h1>`;
  
  ui += `
    <div class="game-info">
      <div>Prize Pool</div>
      <div class="prize-pool" id="display-prize">${game.prizePool} ETB</div>
    </div>
  `;

  if (game.status === 'WAITING') {
    const countdownUI = `<div class="countdown" id="countdown-timer" style="font-size: 24px; color: var(--accent); margin: 10px 0; font-weight: bold;">--:--</div>`;
    if (!myCard) {
      ui += `
        <div class="glass wallet-card">
          <h2>Game Starts Soon!</h2>
          ${countdownUI}
          <p style="margin-bottom: 10px; color: var(--text-muted);">Select your lucky card (1-400)</p>
          <div class="card-selection-grid">
            ${Array.from({ length: 400 }, (_, i) => i + 1).map(num => {
               const isTaken = takenCardsList.has(num);
               return `<div class="select-card-cell ${isTaken ? 'taken' : 'available'}" id="select-card-${num}" data-num="${num}">${isTaken ? 'X' : num}</div>`;
            }).join('')}
          </div>
          <div style="margin-top: 15px;">
            <p id="selected-card-text" style="margin-bottom: 10px; font-weight: bold;">Selected Card: None</p>
            <button id="btn-buy" class="btn" disabled>Buy Card (10 ETB)</button>
          </div>
        </div>
      `;
    } else {
      ui += `
        <div class="glass wallet-card">
          <h2>Waiting for game to start...</h2>
          ${countdownUI}
          <p>Your card (#${myCard.cardNumber}) is ready.</p>
        </div>
      `;
      ui += renderBingoCard(myCard.gridData, drawnNumbers);
    }
  } else if (game.status === 'ACTIVE') {
    if (!myCard) {
      ui += `
        <div class="glass wallet-card" style="border: 2px solid var(--accent);">
          <h2>SPECTATING GAME</h2>
          <p>Please wait for this round to finish.</p>
        </div>
      `;
      const lastDraw = game.drawnNumbers.length > 0 ? game.drawnNumbers[game.drawnNumbers.length - 1] : null;
      if (lastDraw) {
        ui += `<div class="recent-ball" id="recent-ball">${lastDraw}</div>`;
      }
    } else {
      const lastDraw = game.drawnNumbers.length > 0 ? game.drawnNumbers[game.drawnNumbers.length - 1] : null;
      if (lastDraw) {
        ui += `<div class="recent-ball" id="recent-ball">${lastDraw}</div>`;
      }
      
      ui += `<div id="card-container">${renderBingoCard(myCard.gridData, drawnNumbers)}</div>`;
      
      if (myCard.isDisqualified) {
        ui += `<button id="btn-disqualified" class="btn" style="margin-top: 20px; background: #ff3b30; box-shadow: 0 4px 0 #cc2922;">DISQUALIFIED (Skip)</button>`;
      } else {
        ui += `<button id="btn-bingo" class="btn" style="margin-top: 20px;">BINGO!</button>`;
      }
    }
  }

  container.innerHTML = ui;
  attachEvents(container);
};

const attachEvents = (container) => {
  const cells = container.querySelectorAll('.select-card-cell.available');
  cells.forEach(cell => {
    cell.addEventListener('click', (e) => {
      const num = parseInt(e.target.dataset.num);
      if (takenCardsList.has(num)) return; 

      if (selectedCardNumber === num) {
        e.target.classList.remove('selected');
        selectedCardNumber = null;
        document.getElementById('selected-card-text').innerText = `Selected Card: None`;
        const btnBuy = document.getElementById('btn-buy');
        btnBuy.disabled = true;
        btnBuy.innerText = `Buy Card (10 ETB)`;
        return;
      }

      if (selectedCardNumber) {
        const oldCell = document.getElementById(`select-card-${selectedCardNumber}`);
        if (oldCell) oldCell.classList.remove('selected');
      }

      selectedCardNumber = num;
      e.target.classList.add('selected');
      
      document.getElementById('selected-card-text').innerText = `Selected Card: #${num}`;
      
      const btnBuy = document.getElementById('btn-buy');
      btnBuy.disabled = false;
      btnBuy.innerText = `Buy Card #${num} (10 ETB)`;
    });
  });

  const btnBuy = document.getElementById('btn-buy');
  if (btnBuy) {
    btnBuy.addEventListener('click', async () => {
      if (!selectedCardNumber) return;
      const numToBuy = selectedCardNumber;
      btnBuy.disabled = true;
      btnBuy.innerText = 'Buying...';
      try {
        myCard = await buyCard(numToBuy);
        showToast(`Card #${numToBuy} purchased successfully!`, 'success');
        const game = await getCurrentGame();
        updatePlayUI(container, game);
      } catch (e) {
        showToast(e.response?.data?.error || 'Failed to buy card', 'error');
        btnBuy.disabled = false;
        btnBuy.innerText = `Buy Card #${numToBuy} (10 ETB)`;
        if (e.response?.status === 400) {
           const takenArray = await getTakenCards();
           takenCardsList = new Set(takenArray);
           const game = await getCurrentGame();
           updatePlayUI(container, game);
        }
      }
    });
  }

  const btnDisqualified = document.getElementById('btn-disqualified');
  if (btnDisqualified) {
    btnDisqualified.addEventListener('click', () => {
      isFirstLoad = false;
      renderPlay(container);
    });
  }

  const btnBingo = document.getElementById('btn-bingo');
  if (btnBingo) {
    btnBingo.addEventListener('click', async () => {
      btnBingo.disabled = true;
      const originalText = btnBingo.innerText;
      btnBingo.innerText = 'Checking...';
      try {
        const res = await callBingo();
        showWinnerCelebration(res.prize, res.fee);
      } catch (e) {
        const errorMsg = e.response?.data?.error || 'Invalid Bingo';
        showToast(errorMsg, 'error');
        if (errorMsg.includes('disqualified')) {
          const clone = btnBingo.cloneNode(true);
          clone.innerText = 'DISQUALIFIED (Skip)';
          clone.style.background = '#ff3b30';
          clone.style.boxShadow = '0 4px 0 #cc2922';
          clone.disabled = false;
          clone.id = 'btn-disqualified';
          clone.addEventListener('click', () => { 
            isFirstLoad = false;
            renderPlay(container); 
          });
          btnBingo.parentNode.replaceChild(clone, btnBingo);
          myCard.isDisqualified = true; // Update local state
        } else {
          btnBingo.disabled = false;
          btnBingo.innerText = originalText;
        }
      }
    });
  }
};

// Issue #4: Register socket listeners exactly once using socket.on directly
function registerSocketListeners() {
  socket.on('prize_pool_updated', (data) => {
    const prizeEl = document.getElementById('display-prize');
    if (prizeEl && (!currentGameId || data.gameId === currentGameId)) {
      prizeEl.innerText = `${data.prizePool} ETB`;
    }
  });

  socket.on('number_drawn', (data) => {
    if (currentGameId === data.gameId) {
      drawnNumbers.add(data.number);
      let recentBall = document.getElementById('recent-ball');
      if (!recentBall) {
        const info = document.querySelector('.game-info');
        if (info) {
          info.insertAdjacentHTML('afterend', `<div class="recent-ball" id="recent-ball">${data.number}</div>`);
        }
      } else {
        recentBall.innerText = data.number;
        recentBall.style.animation = 'none';
        recentBall.offsetHeight; 
        recentBall.style.animation = 'rollIn 0.5s ease-out';
      }
      const cell = document.getElementById(`cell-${data.number}`);
      if (cell && !cell.classList.contains('marked')) {
        cell.classList.add('marked');
      }
    }
  });

  socket.on('game_ended', (data) => {
    if (currentGameId === data.gameId) {
      const winnersText = data.winners && data.winners.length > 0 ? `Winners: ${data.winners.join(', ')}` : 'No winners this round.';
      showToast(`Game Ended! ${winnersText}`, 'success');
      // Issue #15: Reduced delay from 5s to 2s for faster transition
      setTimeout(() => {
        const container = document.getElementById('view-play');
        if (container && container.classList.contains('active')) {
          renderPlay(container);
        }
      }, 2000);
    }
  });

  socket.on('game_countdown', (data) => {
    if (currentGameId === data.gameId) {
      const timerEl = document.getElementById('countdown-timer');
      if (timerEl) {
        const m = Math.floor(data.remainingSeconds / 60).toString().padStart(2, '0');
        const s = (data.remainingSeconds % 60).toString().padStart(2, '0');
        timerEl.innerText = `${m}:${s}`;
      }
    }
  });

  socket.on('game_started', (data) => {
    if (currentGameId === data.gameId) {
      showToast('Game has started!', 'success');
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

  // Issue #16: Only re-render if the play tab is active and not showing a loading screen
  socket.on('new_game_waiting', () => {
    // Reset state for the new game
    currentGameId = null;
    myCard = null;
    drawnNumbers = new Set();
    takenCardsList = new Set();
    selectedCardNumber = null;
    
    const container = document.getElementById('view-play');
    if (container && container.classList.contains('active')) {
      renderPlay(container);
    }
  });
}

// Winner Celebration Function
const showWinnerCelebration = (prize, fee) => {
  const overlay = document.createElement('div');
  overlay.className = 'celebration-overlay';
  
  const netPrize = parseFloat(prize).toFixed(2);
  const platformFee = parseFloat(fee).toFixed(2);
  
  overlay.innerHTML = `
    <div class="rocket">🚀</div>
    <div class="celebration-title">🎉 BINGO! 🎉</div>
    <div class="celebration-box">
      <div style="font-size: 1.5rem; margin-bottom: 10px;">Platform Fee Deducted: <span style="color:#ffcc00; font-weight:bold;">${platformFee} ETB</span></div>
      <div style="font-size: 2.5rem; font-weight: 900; margin-bottom: 10px;">Net Prize Won:</div>
      <div style="font-size: 4rem; font-weight: 900; color: #fff; text-shadow: 0 4px 10px rgba(0,0,0,0.5);">${netPrize} ETB</div>
    </div>
    <div style="margin-top: 30px; font-size: 1.2rem; opacity: 0.8; animation: fadeIn 1s infinite alternate;">Redirecting to next game...</div>
  `;
  
  document.body.appendChild(overlay);
  
  // Confetti effect
  for (let i = 0; i < 50; i++) {
    const confetti = document.createElement('div');
    confetti.className = 'confetti';
    confetti.style.left = Math.random() * 100 + 'vw';
    confetti.style.animationDuration = (Math.random() * 3 + 2) + 's';
    confetti.style.animationDelay = Math.random() * 2 + 's';
    overlay.appendChild(confetti);
  }
  
  // Issue #3: Remove overlay and properly reset state before re-rendering
  setTimeout(async () => {
    if (overlay.parentNode) {
      overlay.parentNode.removeChild(overlay);
    }
    // Reset all game state for the new game
    currentGameId = null;
    myCard = null;
    drawnNumbers = new Set();
    takenCardsList = new Set();
    selectedCardNumber = null;
    
    const container = document.getElementById('view-play');
    if (container && container.classList.contains('active')) {
      renderPlay(container);
    }
  }, 6000);
};

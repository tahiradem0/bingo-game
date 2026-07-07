import { getCurrentGame, buyCard, callBingo, getTakenCards } from '../api.js';
import { socket } from '../socket.js';
import { showToast } from '../utils.js';

let currentGameId = null;
let cachedGame = null; // Used for zero-latency UI updates
let myCard = null;
let drawnNumbers = new Set();
let takenCardsList = new Set();
let selectedCardNumber = null;
let iAmWinner = false;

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
  }
  isFirstLoad = false;
  
  try {
    const game = await getCurrentGame();
    cachedGame = game;
    
    if (game.status === 'NONE') {
      container.innerHTML = `
        <h1>Relax Bingo</h1>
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

const updatePlayUI = (container, game) => {
  if (game?.serverTime) {
    serverTimeOffset = game.serverTime - Date.now();
  }
  const userName = game?.user?.firstName || game?.user?.username || 'Player';
  const totalBalance = (game?.user?.depositBalance || 0) + (game?.user?.winningBalance || 0) + (game?.user?.welcomeBonus || 0);
  
  const logoOrBallHTML = (game?.status === 'ACTIVE') 
    ? `<div id="recent-ball-container" style="text-align: center; margin-bottom: 5px; height: 90px; display: flex; justify-content: center; align-items: center;">
         <!-- RECENT BALL INJECTED HERE -->
       </div>`
    : `<div style="text-align: center; margin-bottom: 5px; height: 90px; display: flex; justify-content: center; align-items: center;">
         <img src="/logo.png" alt="Relax Bingo" style="height: 90px; filter: drop-shadow(0 6px 12px rgba(0,0,0,0.4));" onerror="this.style.display='none'" />
       </div>`;

  const headerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; padding: 12px 15px; margin-bottom: 15px; background: rgba(255, 255, 255, 0.1); border-radius: 16px; backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); box-shadow: 0 8px 32px rgba(0,0,0,0.15); border: 1px solid rgba(255, 255, 255, 0.2);">
       <div style="text-align: left; display: flex; align-items: center; gap: 12px;">
           ${(window.Telegram?.WebApp?.initDataUnsafe?.user?.photo_url) 
              ? `<img src="${window.Telegram.WebApp.initDataUnsafe.user.photo_url}" style="width: 42px; height: 42px; border-radius: 50%; object-fit: cover; box-shadow: 0 4px 10px rgba(0,0,0,0.3);" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" />
                 <div style="display: none; width: 42px; height: 42px; border-radius: 50%; background: linear-gradient(135deg, #ffcc00, #ff9900); justify-content: center; align-items: center; font-weight: 900; font-size: 1.3rem; color: #1a1a2e; box-shadow: 0 4px 10px rgba(255,204,0,0.4);">
                    ${Array.from(userName)[0].toUpperCase()}
                 </div>`
              : `<div style="width: 42px; height: 42px; border-radius: 50%; background: linear-gradient(135deg, #ffcc00, #ff9900); display: flex; justify-content: center; align-items: center; font-weight: 900; font-size: 1.3rem; color: #1a1a2e; box-shadow: 0 4px 10px rgba(255,204,0,0.4);">
                    ${Array.from(userName)[0].toUpperCase()}
                 </div>`
           }
           <div>
               <div style="color: rgba(255, 255, 255, 0.8); font-size: 0.75rem; font-weight: 500; text-transform: uppercase; letter-spacing: 0.5px;">Welcome back,</div>
               <div style="color: #ffffff; font-weight: 800; font-size: 1.1rem; text-shadow: 0 2px 4px rgba(0,0,0,0.3);">${userName}</div>
           </div>
       </div>
       
       <div style="text-align: right; background: rgba(0, 0, 0, 0.25); padding: 6px 12px; border-radius: 12px; border: 1px solid rgba(255, 255, 255, 0.05); box-shadow: inset 0 2px 4px rgba(0,0,0,0.2);">
           <div style="color: rgba(255, 255, 255, 0.6); font-size: 0.65rem; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 2px;">Total Balance</div>
           <div style="color: #ffcc00; font-weight: 900; font-size: 1.05rem; text-shadow: 0 2px 5px rgba(0,0,0,0.5);">${totalBalance.toFixed(2)} <span style="font-size:0.7rem; color: rgba(255,255,255,0.8);">ETB</span></div>
       </div>
    </div>
    ${logoOrBallHTML}
  `;

  if (!game || game.status === 'NONE') {
    container.innerHTML = `
      ${headerHTML}
      <div class="glass wallet-card" style="margin-top: 20px;">
        <h2>${game?.message || 'No active game right now.'}</h2>
      </div>
    `;
    return;
  }

  let ui = `
    ${headerHTML}
  `;
  
  ui += `
    <div style="text-align: center; margin: -5px 0 10px 0; z-index: 10; position: relative;">
      <div style="display: inline-block; background: linear-gradient(to bottom, #ffea00, #ff9900); padding: 4px 20px; border-radius: 30px; box-shadow: 0 2px 10px rgba(255, 153, 0, 0.6), inset 0 -2px 0 rgba(0,0,0,0.2); border: 2px solid #fff;">
         <div style="color: #663300; font-size: 0.65rem; font-weight: 900; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 0px;">Jackpot Prize Pool</div>
         <div id="display-prize" style="color: #ffffff; font-size: 1.8rem; font-weight: 900; text-shadow: 0 2px 4px rgba(0,0,0,0.4), 0 0 10px rgba(255,255,255,0.8); line-height: 1;">${game.prizePool} <span style="font-size: 0.9rem; color: rgba(255,255,255,0.9);">ETB</span></div>
      </div>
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
    if (!myCard) {
      ui += `
        <div style="background: linear-gradient(145deg, #16213e, #0f3460); border: 2px solid #4a69bd; box-shadow: 0 15px 35px rgba(0,0,0,0.5), inset 0 0 25px rgba(74, 105, 189, 0.3); border-radius: 24px; overflow: hidden; padding: 25px 10px; margin: 0 -10px; text-align: center;">
          <h2 style="color: #ff4757; text-transform: uppercase; font-size: 1.6rem; font-weight: 900; text-shadow: 0 0 15px rgba(255, 71, 87, 0.6); letter-spacing: 1.5px; margin: 0;">Next Game In</h2>
          ${countdownUI}
          
          <div style="background: rgba(0,0,0,0.3); border-radius: 12px; padding: 10px 5px; border: 1px solid rgba(255,255,255,0.1);">
            <p style="margin-bottom: 15px; color: #a4b0be; font-weight: 600; font-size: 0.95rem; text-transform: uppercase; letter-spacing: 0.5px;">Select your lucky card (1-400)</p>
            <div class="card-selection-grid">
              ${Array.from({ length: 400 }, (_, i) => i + 1).map(num => {
                 const isTaken = takenCardsList.has(num);
                 return `<div class="select-card-cell ${isTaken ? 'taken' : 'available'}" id="select-card-${num}" data-num="${num}">${isTaken ? 'X' : num}</div>`;
              }).join('')}
            </div>
          </div>
          
          <div style="margin-top: 20px;">
            <div id="selected-card-text" style="margin-bottom: 15px; font-weight: 800; color: #ffffff; font-size: 1.1rem; text-shadow: 0 2px 4px rgba(0,0,0,0.5);">Selected Card: None</div>
            <button id="btn-buy" class="btn" style="width: 100%; font-size: 1.3rem; letter-spacing: 1px; text-transform: uppercase; padding: 16px;" disabled>Buy Card (10 ETB)</button>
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
    const lastDraw = game.drawnNumbers.length > 0 ? game.drawnNumbers[game.drawnNumbers.length - 1] : null;
    if (lastDraw) {
      ui = ui.replace('<!-- RECENT BALL INJECTED HERE -->', `<div class="recent-ball" id="recent-ball" style="margin: 0; transform: scale(1.2); box-shadow: 0 10px 20px rgba(0,0,0,0.6);">${formatBingoNumber(lastDraw)}</div>`);
    } else {
      ui = ui.replace('<!-- RECENT BALL INJECTED HERE -->', `<div style="color: #fff; font-weight: bold; font-size: 1.2rem; text-shadow: 0 2px 4px rgba(0,0,0,0.5);">Drawing first number...</div>`);
    }

    if (!myCard) {
      ui += `
        <div class="glass wallet-card" style="border: 2px solid var(--accent);">
          <h2>SPECTATING GAME</h2>
          <p>Please wait for this round to finish.</p>
        </div>
      `;
    } else {
      // Pass an empty set so it doesn't auto-mark previously drawn numbers on re-render
      ui += `<div id="card-container">${renderBingoCard(myCard.gridData, new Set())}</div>`;
      
      if (myCard.isDisqualified) {
        ui += `<button id="btn-disqualified" class="btn" style="margin-top: 5px; background: #ff3b30; box-shadow: 0 4px 0 #cc2922;">DISQUALIFIED (Skip)</button>`;
      } else {
        ui += `<button id="btn-bingo" class="btn" style="margin-top: 5px; width: 100%; font-size: 1.5rem; letter-spacing: 2px;">BINGO!</button>`;
      }
    }
  }

  container.innerHTML = ui;
  attachEvents(container);
};

const attachEvents = (container) => {
  // Manual Marking Logic
  const bingoCells = container.querySelectorAll('.bingo-cell:not(.free)');
  bingoCells.forEach(cell => {
    cell.addEventListener('click', (e) => {
      const num = parseInt(e.target.innerText);
      if (drawnNumbers.has(num)) {
        e.target.classList.toggle('marked');
      } else {
        showToast('That number has not been drawn yet!', 'warning');
      }
    });
  });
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
        const buyRes = await buyCard(numToBuy);
        myCard = buyRes.card || buyRes; // Support new {card, user} format or old format
        
        if (buyRes.user && cachedGame) {
           cachedGame.user = buyRes.user; // Instantly updates the Balance UI at the top!
        }
        
        showToast(`Card #${numToBuy} purchased successfully!`, 'success');
        
        // Prevent stale prize pool data by grabbing the latest value from the screen
        const livePrize = document.getElementById('display-prize')?.innerText.replace(' ETB', '');
        if (livePrize && cachedGame) cachedGame.prizePool = parseFloat(livePrize);
        
        updatePlayUI(container, cachedGame); // INSTANT update using cache!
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
      
      // OPTIMISTIC LOCAL VALIDATION (Instant Response, Zero Latency)
      const isLocalBingo = checkBingoLocally(myCard.gridData);
      
      if (!isLocalBingo) {
        showToast('You do not have a BINGO yet! Keep marking numbers.', 'warning');
        btnBingo.disabled = false;
        btnBingo.innerText = originalText;
        return;
      }
      try {
        const res = await callBingo();
        // Server accepted! Now we wait for grace period to end.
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
      }
    });
  }
};

function checkBingoLocally(grid) {
  const visuallyMarked = new Set();
  document.querySelectorAll('.bingo-cell.marked').forEach(cell => {
    const text = cell.innerText;
    if (text !== '★') visuallyMarked.add(parseInt(text));
  });
  visuallyMarked.add(0); // FREE space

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

// Issue #4: Register socket listeners exactly once using socket.on directly
// Remove existing listeners first to prevent duplicates during Vite Hot Module Replacement (HMR)
socket.off('prize_pool_updated');
socket.off('number_drawn');
socket.off('game_ended');
socket.off('game_sync');
socket.off('game_started');
socket.off('card_purchased');

socket.on('prize_pool_updated', (data) => {
  const prizeEl = document.getElementById('display-prize');
  if (prizeEl && (!currentGameId || data.gameId === currentGameId)) {
    prizeEl.innerText = `${data.prizePool} ETB`;
  }
});

socket.on('number_drawn', (data) => {
    if (currentGameId === data.gameId) {
      // Self-healing UI sync: If the frontend missed the game_started event due to lag, force a UI re-render
      if (!document.getElementById('recent-ball-container')) {
        const container = document.getElementById('view-play');
        if (container && container.classList.contains('active')) {
          renderPlay(container);
        }
        return;
      }

      // Sync the entire set to recover any missed numbers due to temporary connection drops
      if (data.drawnNumbers) {
        data.drawnNumbers.forEach(num => drawnNumbers.add(num));
      } else {
        drawnNumbers.add(data.number);
      }
      
      let recentBall = document.getElementById('recent-ball');
      if (!recentBall) {
        const container = document.getElementById('recent-ball-container');
        if (container) {
          container.innerHTML = `<div class="recent-ball" id="recent-ball" style="margin: 0; transform: scale(1.2); box-shadow: 0 10px 20px rgba(0,0,0,0.6);">${formatBingoNumber(data.number)}</div>`;
        }
      } else {
        recentBall.innerText = formatBingoNumber(data.number);
        recentBall.style.animation = 'none';
        recentBall.offsetHeight; 
        recentBall.style.animation = 'rollIn 0.5s ease-out';
      }
    }
  });

  socket.on('game_ended', (data) => {
    if (currentGameId === data.gameId) {
      if (iAmWinner) {
        showWinnerCelebration(data.prize, 0, data.winners.length > 1);
      } else {
        const winnersText = data.winners && data.winners.length > 0 ? `Winners: ${data.winners.join(', ')}` : 'No winners this round.';
        showToast(data.message || `Game Ended! ${winnersText}`, 'success');
        
        setTimeout(() => {
          const container = document.getElementById('view-play');
          if (container && container.classList.contains('active')) {
            renderPlay(container);
          }
        }, 2000);
      }
    }
  });

  let localTimerInterval = null;
  let currentTargetTime = 0;
  
  socket.on('game_sync', (data) => {
    if (currentGameId === data.gameId) {
      if (data.serverTime) {
        serverTimeOffset = data.serverTime - Date.now();
      }
      currentTargetTime = new Date(data.startTime).getTime();
      
      if (!localTimerInterval) {
        localTimerInterval = setInterval(() => {
          const remainingSeconds = Math.max(0, Math.floor((currentTargetTime - (Date.now() + serverTimeOffset)) / 1000));
          const timerEl = document.getElementById('countdown-timer');
          
          if (timerEl) {
            const m = Math.floor(remainingSeconds / 60).toString().padStart(2, '0');
            const s = (remainingSeconds % 60).toString().padStart(2, '0');
            timerEl.innerText = `${m}:${s}`;
          } else {
            // If the element is destroyed, clear interval
            clearInterval(localTimerInterval);
            localTimerInterval = null;
          }
        }, 100); // 100ms for ultra smooth updates immune to network jitter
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
    iAmWinner = false;
    
    const container = document.getElementById('view-play');
    if (container && container.classList.contains('active')) {
      renderPlay(container);
    }
  });
// End of socket listeners

// Winner Celebration Function
const showWinnerCelebration = (prize, fee, isSplit = false) => {
  const overlay = document.createElement('div');
  overlay.className = 'celebration-overlay';
  
  const netPrize = parseFloat(prize).toFixed(2);
  const platformFee = parseFloat(fee).toFixed(2);
  const splitMsg = isSplit ? `<div style="color: #ffcc00; font-size: 1.2rem; font-weight: bold; margin-bottom: 10px;">(Split Pot With Other Winners!)</div>` : '';
  
  overlay.innerHTML = `
    <div class="rocket">🚀</div>
    <div class="celebration-title">🎉 BINGO! 🎉</div>
    <div class="celebration-box">
      ${splitMsg}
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
    iAmWinner = false;
    
    const container = document.getElementById('view-play');
    if (container && container.classList.contains('active')) {
      renderPlay(container);
    }
  }, 6000);
};

import {
  getRooms,
  getCurrentGame,
  getTakenCards,
  buyCard,
  cancelCard,
  callBingo,
  getConfig,
  getUser,
  getStreak,
  claimStreak
} from '../api.js';
import { socket } from '../socket.js';
import { showToast, escapeHtml } from '../utils.js';
import { generateCardGridFor } from '../cardGrid.js';
import { renderCallerBoard, updateCallerBoard } from './CallerBoard.js';
import { renderStatsBar, updateStat } from './StatsBar.js';
import {
  playSound,
  playNumberCall,
  playBingoCall,
  preloadNumberClips,
  renderSoundToggle,
  attachSoundToggleEvent,
  CALLER_VOICES,
  getCallerVoice,
  setCallerVoice,
  previewCallerVoice
} from './SoundManager.js';

let currentGameId = null;
let activeRoomId = null;
let currentRoom = null;
let balanceHidden = localStorage.getItem('relax_balance_hidden') === 'true';
let cachedGame = null;
let myCards = [];
let drawnNumbers = new Set();
let drawnHistory = [];
let takenCardsList = new Set();
let runtimeConfig = { cardPrice: 10, maxCardsPerGame: 5 };
let playContainer = null;
let renderToken = 0;
let isFirstLoad = true;
let cachedStreak = null;
let walletDelta = 0;
let autoPlayEnabled = localStorage.getItem('relax_autoplay') !== 'false';
// Marks the player makes by hand when auto play is off: cardId -> Set<number>.
let manualMarks = new Map();

const isManualPlay = () => cachedGame?.status === 'ACTIVE' && !autoPlayEnabled;

const manualMarksFor = (cardId) => {
  let marks = manualMarks.get(cardId);
  if (!marks) {
    marks = new Set();
    manualMarks.set(cardId, marks);
  }
  return marks;
};

let localTimerInterval = null;
let currentTargetTime = 0;
let currentIntervalSec = 120;
let serverTimeOffset = 0;
let timeStuckOnZero = 0;
let autoBingoPending = false;
let lastAutoBingoCount = -1;
const pendingBingoClaims = new Set();
const submittedBingoClaims = new Set();

export const renderBingoCard = (cardData, drawnSet, isWinnerDisplay = false, manualMarkedSet = null) => {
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
      // In manual play only the numbers the player taps are marked.
      const manual = manualMarkedSet !== null && !isFree;
      const isMarked = isFree || (manual ? manualMarkedSet.has(num) : drawnSet.has(num));
      const isCallable = manual && !isMarked && drawnSet.has(num);

      let classes = 'bingo-cell';
      if (isFree) classes += ' free';
      if (isMarked) classes += ' marked';
      if (isCallable) classes += ' callable';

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

const renderStreakCard = () => {
  const streak = cachedStreak;
  // Show the card only while today's reward can be claimed. After the claim it
  // disappears and comes back on the next day.
  if (!streak?.enabled || !streak.claimable) return '';
  const rewards = (streak.rewards || []).slice(0, 7);
  const days = rewards
    .map((amount, index) => {
      const day = index + 1;
      const done = day < streak.streak;
      const today = day === streak.streak;
      return `
        <div class="streak-day ${done ? 'done' : ''} ${today ? 'today' : ''}">
          <span class="streak-day-label">D${day}</span>
          <span class="streak-day-amount">${money(amount)}</span>
        </div>
      `;
    })
    .join('');
  return `
    <div class="streak-card">
      <div class="streak-head">
        <span class="streak-title">Daily streak</span>
        <span class="streak-fire">🔥 <b>${streak.streak}</b> day${streak.streak === 1 ? '' : 's'}</span>
      </div>
      <div class="streak-days">${days}</div>
      <button id="btn-claim-streak" class="streak-claim">Claim ${money(streak.reward)} ETB</button>
    </div>
  `;
};

const totalBalanceOf = (game) =>
  (game?.user?.depositBalance || 0) + (game?.user?.winningBalance || 0) + (game?.user?.welcomeBonus || 0);

// Leave the current room and show the wager lobby again.
export const resetPlayToLobby = () => {
  activeRoomId = null;
  currentGameId = null;
  stopLocalTimer();
};

export const isInGameRoom = () => Boolean(activeRoomId);

const EYE_ON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EYE_OFF = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><path d="m3 3 18 18"/></svg>`;

const balanceMarkup = (total) =>
  balanceHidden ? '••••••' : `${money(total)} <small>ETB</small>`;

// First page: wager lobby with one button per stake room.
const renderLobby = async (container) => {
  const token = ++renderToken;
  stopLocalTimer();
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
    const [roomsData, user] = await Promise.all([
      getRooms(),
      getUser().catch(() => null)
    ]);
    if (token !== renderToken) return;

    const rooms = Array.isArray(roomsData?.rooms) ? roomsData.rooms : [];
    const total = totalBalanceOf({ user });

    container.innerHTML = `
      <div class="lobby-page">
        <div class="lobby-hero">
          <span class="lobby-orb lobby-orb-a" aria-hidden="true"></span>
          <span class="lobby-orb lobby-orb-b" aria-hidden="true"></span>
          <h1>Welcome<br>to<br><span>Relax Bingo</span></h1>
        </div>

        <div class="lobby-balance">
          <span class="lobby-balance-wallet" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18"/></svg>
          </span>
          <span class="lobby-balance-value" id="lobby-balance-value">${balanceMarkup(total)}</span>
          <button class="lobby-eye" id="btn-toggle-balance" type="button" aria-label="Show or hide balance">
            ${balanceHidden ? EYE_OFF : EYE_ON}
          </button>
        </div>

        <div class="lobby-stakes">
          <h2>Choose Your Stake</h2>
          <div class="stake-list">
            ${
              rooms.length === 0
                ? '<p class="lobby-empty">No rooms are open yet.</p>'
                : rooms
                    .map(
                      (room, index) => `
                <button class="stake-row stake-${index % 3}" type="button" data-room="${escapeHtml(room.id)}">
                  <span class="stake-play">Play</span>
                  <span class="stake-text">${escapeHtml(room.name)}</span>
                  <span class="stake-price">${Number(room.price)} Br</span>
                </button>`
                    )
                    .join('')
            }
          </div>
        </div>

        <p class="lobby-foot">Relax Bingo</p>
      </div>
    `;

    container.querySelectorAll('.stake-row').forEach((button) => {
      button.addEventListener('click', () => {
        const roomId = button.getAttribute('data-room');
        if (!roomId) return;
        activeRoomId = roomId;
        currentRoom = rooms.find((room) => room.id === roomId) || null;
        container.innerHTML = `
          <div class="play-loading">
            <div class="play-loading-ring" aria-hidden="true"></div>
            <p class="play-loading-text">Loading room...</p>
          </div>
        `;
        renderPlay(container);
      });
    });

    document.getElementById('btn-toggle-balance')?.addEventListener('click', () => {
      balanceHidden = !balanceHidden;
      localStorage.setItem('relax_balance_hidden', String(balanceHidden));
      const value = document.getElementById('lobby-balance-value');
      const button = document.getElementById('btn-toggle-balance');
      if (value) value.innerHTML = balanceMarkup(total);
      if (button) button.innerHTML = balanceHidden ? EYE_OFF : EYE_ON;
    });
  } catch (error) {
    if (token !== renderToken) return;
    container.innerHTML = `
      <div class="glass wallet-card" style="text-align:center;">
        <h2>Could not load the rooms</h2>
        <p style="margin: 10px 0 18px;">${escapeHtml(error?.response?.data?.error || error.message || 'Please try again.')}</p>
        <button id="btn-retry-lobby" class="btn">Retry</button>
      </div>
    `;
    document.getElementById('btn-retry-lobby')?.addEventListener('click', () => renderPlay(container));
  }
};

export const renderPlay = async (container) => {
  playContainer = container;
  if (!activeRoomId) {
    await renderLobby(container);
    return;
  }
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
    const [game, streak] = await Promise.all([
      getCurrentGame(activeRoomId),
      getStreak().catch(() => null)
    ]);
    if (token !== renderToken) return;

    // /game/current already returns the public settings, so skip the extra
    // /config request (and its CORS round trip) on load.
    runtimeConfig = game.settings || (await getConfig());
    const rooms = Array.isArray(game.rooms) ? game.rooms : [];
    const resolvedRoom = rooms.find((room) => room.id === (game.roomId || activeRoomId));
    if (resolvedRoom) currentRoom = resolvedRoom;
    if (currentRoom) runtimeConfig = { ...runtimeConfig, cardPrice: currentRoom.price };
    cachedGame = game;
    cachedStreak = streak;
    walletDelta = 0;

    if (game.status === 'NONE') {
      stopLocalTimer();
      container.innerHTML = `
        <div class="room-bar">
          <button id="btn-back-lobby" class="room-back" type="button" aria-label="Back to rooms">‹</button>
          <div class="room-title">${escapeHtml(currentRoom?.name || 'Game room')}</div>
                <span class="room-price">${currentRoom ? `${Number(currentRoom.price)} Br` : ''}</span>
      ${renderRoomControls()}
    </div>
    ${renderStatsBar(game, totalBalanceOf(game))}
    <div class="glass wallet-card">
      <h2>${game.message}</h2>
      <button id="btn-refresh-game" class="btn" style="margin-top: 20px;">Check for a new round</button>
    </div>
    ${renderVoicePicker()}
  `;
      bindStaticEvents(container);
      attachSoundToggleEvent();
      return;
    }

    if (currentGameId !== game.id || game.status === 'WAITING') manualMarks = new Map();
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
          const taken = await getTakenCards(activeRoomId);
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

const VOICE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z"/><path d="M19 11a7 7 0 0 1-14 0"/><path d="M12 18v3"/></svg>`;

const voiceLabel = () => CALLER_VOICES.find((voice) => voice.id === getCallerVoice())?.label || 'Ameha';

const renderVoicePicker = () => `
  <div id="voice-picker" class="voice-picker" hidden>
    <div class="voice-picker-card" role="dialog" aria-modal="true" aria-label="Caller voice">
      <h3>Caller voice</h3>
      <div class="voice-list">
        ${CALLER_VOICES.map((voice) => {
          const selected = voice.id === getCallerVoice();
          return `<button class="voice-option ${selected ? 'selected' : ''}" type="button" data-voice-id="${escapeHtml(voice.id)}" role="menuitemradio" aria-checked="${selected}">
            <span class="voice-name">${escapeHtml(voice.label)}</span>
            <span class="voice-hint">${escapeHtml(voice.hint)}</span>
            <span class="voice-check" aria-hidden="true">✓</span>
          </button>`;
        }).join('')}
      </div>
      <button class="btn voice-close" type="button" id="btn-voice-close">Done</button>
    </div>
  </div>
`;

const renderRoomControls = () => `
  <div class="room-controls">
    <button id="btn-autoplay-toggle" class="room-toggle ${autoPlayEnabled ? 'on' : 'off'}" type="button" role="switch" aria-checked="${autoPlayEnabled}" aria-label="Auto play ${autoPlayEnabled ? 'on' : 'off'}">
      <span class="room-toggle-label">Auto</span>
      <span class="room-toggle-state">${autoPlayEnabled ? 'ON' : 'OFF'}</span>
    </button>
    <button id="btn-voice-picker" class="room-voice" type="button" title="Caller voice: ${escapeHtml(voiceLabel())}" aria-label="Choose caller voice">
      ${VOICE_ICON}
    </button>
    ${renderSoundToggle()}
  </div>
`;

const updatePlayUI = (container, game) => {
  // Never re-derive the clock offset from `game.serverTime` here: that value
  // was captured when the game was fetched, so using it on a later local
  // re-render (e.g. right after buying a card) would shift the offset by the
  // seconds that have elapsed and make the countdown jump forward.
  const totalBalance = totalBalanceOf(game);
  const maxCards = runtimeConfig.maxCardsPerGame || game?.settings?.maxCardsPerGame || 5;
  const minPlayers = Math.max(1, Number(runtimeConfig.minPlayersToStart || 2));
  const roomPlayers = Number(game?.playerCount || 0);

  let ui = `
    <div class="room-bar">
      <button id="btn-back-lobby" class="room-back" type="button" aria-label="Back to rooms">‹</button>
      <div class="room-title">${escapeHtml(currentRoom?.name || 'Game room')}</div>
      <span class="room-price">${currentRoom ? `${Number(currentRoom.price)} Br` : ''}</span>
      ${renderRoomControls()}
    </div>
  `;
  ui += renderStatsBar(game, totalBalance);

  if (game.status === 'WAITING') {
    preloadNumberClips();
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
      <div class="countdown" id="countdown-timer">${countdownMarkup(initialTimer)}</div>
      <div class="countdown-track" aria-hidden="true">
        <div class="countdown-fill" id="countdown-progress" style="width: ${initialProgress.toFixed(1)}%"></div>
      </div>
    `;

    // All 400 numbers stay on the shelf so a taken card never disappears.
    // Each cell shows its real state: selected by you, taken by someone
    // else, or free to pick.
    const myCardNumbers = new Set(myCards.map((card) => card.cardNumber));
    const atLimit = myCards.length >= maxCards;

    ui += `
      <div class="waiting-panel">
        ${countdownUI}

        <div class="shelf-head">
          <span>Your cards</span>
          <span class="shelf-count">${myCards.length} / ${maxCards}</span>
        </div>
    `;

    ui += `
      <div class="buy-grid-wrap">
        <div class="card-selection-grid">
          ${Array.from({ length: 400 }, (_, i) => i + 1)
            .map((num) => {
              const mine = myCardNumbers.has(num);
              const taken = takenCardsList.has(num) && !mine;
              const state = mine
                ? 'selected'
                : taken
                  ? 'taken'
                  : atLimit
                    ? 'available locked'
                    : 'available';
              return `<div class="select-card-cell ${state}" data-num="${num}">${num}</div>`;
            })
            .join('')}
        </div>
        <div class="grid-legend">
          <span><i class="legend-dot selected"></i>Yours</span>
          <span><i class="legend-dot available"></i>Free</span>
          <span><i class="legend-dot taken"></i>Taken</span>
        </div>
      </div>
    `;

    if (atLimit) {
      ui += `
        <div class="full-message">
          <span class="full-check" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 13 4 4L19 7"/></svg>
          </span>
          <div class="full-text">
            <strong>You're in!</strong>
            <span>Maximum ${maxCards} cards selected — tap one to release it</span>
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

    // Daily streak lives under everything: below the waiting panel and below
    // the previewed cards, so selecting a card never leaves it sandwiched
    // between the picker and the card.
    ui += renderStreakCard();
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
      const manualBingo = game.bingoMode === 'MANUAL';
      const manualPlay = isManualPlay();
      // In AUTO mode the BINGO button only appears when the player turns auto play off.
      const showClaimButton = manualBingo || !autoPlayEnabled;
      ui += myCards
        .map((card) => {
          const disqualified = Boolean(card.isDisqualified);
          const submitted = submittedBingoClaims.has(card.id) || Boolean(card.isWinner);
          const claiming = pendingBingoClaims.has(card.id);
          const marks = manualPlay ? manualMarksFor(card.id) : null;
          // Manual play: BINGO unlocks only after the player marks a full line.
          const lineReady = !manualPlay || gridHasBingo(card.gridData, marks);
          const claimControl = showClaimButton
            ? `<button class="btn btn-claim-bingo" data-card-id="${escapeHtml(card.id)}" ${
                disqualified || submitted || claiming || !lineReady ? 'disabled' : ''
              } style="margin-top: 8px; width: 100%;">
                 ${
                   disqualified
                     ? 'Card disqualified'
                     : submitted
                       ? 'Bingo claim submitted'
                       : claiming
                         ? 'Checking card...'
                         : 'BINGO'
                 }
               </button>`
            : '';
          return `<div class="card-container" data-card-id="${escapeHtml(card.id)}">
            ${renderBingoCard(card.gridData, drawnNumbers, false, marks)}
            ${claimControl}
          </div>`;
        })
        .join('');

      if (manualBingo) {
        ui += `<p class="txn-note" style="text-align:center; margin: 8px 0;">
          Press BINGO on a completed card. A false claim disqualifies only that card.
        </p>`;
      } else if (manualPlay) {
        ui += `<p class="txn-note" style="text-align:center; margin: 8px 0;">
          Auto play is off. Tap the called numbers on your card, then press BINGO.
        </p>`;
      }

      const allDisqualified = myCards.every((card) => card.isDisqualified);
      if (allDisqualified) {
        ui += `<button id="btn-disqualified" class="btn" style="margin-top: 5px; background: #ff3b30; box-shadow: 0 4px 0 #cc2922;">DISQUALIFIED (Skip)</button>`;
      }
    }
    ui += `</div></div>`;
  }

  ui += renderVoicePicker();
  container.innerHTML = ui;
  bindStaticEvents(container);
  attachSoundToggleEvent();
  autoCallBingo();
};

// Update the card shelf in place. A purchase, a release, or another player
// taking a card must never rebuild the page: rebuilding made the whole grid
// disappear for a moment. Only the affected cell classes and the card count
// change.
const syncShelfUI = (container, game) => {
  if (!container || !game || game.status !== 'WAITING') return;
  const maxCards = runtimeConfig.maxCardsPerGame || game?.settings?.maxCardsPerGame || 5;
  const myCardNumbers = new Set(myCards.map((card) => card.cardNumber));
  const atLimit = myCards.length >= maxCards;

  container.querySelectorAll('.select-card-cell').forEach((cell) => {
    const num = Number(cell.dataset.num);
    const mine = myCardNumbers.has(num);
    const taken = takenCardsList.has(num) && !mine;
    cell.classList.toggle('selected', mine);
    cell.classList.toggle('taken', taken);
    cell.classList.toggle('available', !mine && !taken && !atLimit);
    cell.classList.toggle('locked', !mine && !taken && atLimit);
  });

  const countEl = container.querySelector('.shelf-count');
  if (countEl) countEl.textContent = `${myCards.length} / ${maxCards}`;

  let stack = container.querySelector('.my-cards-stack');
  if (myCards.length === 0) {
    if (stack) stack.remove();
    return;
  }
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'my-cards-stack';
    const panel = container.querySelector('.waiting-panel');
    if (panel) panel.insertAdjacentElement('afterend', stack);
  }
  const sig = myCards.map((card) => `${card.id}:${card.cardNumber}`).join(',');
  if (stack.dataset.sig !== sig) {
    stack.dataset.sig = sig;
    stack.innerHTML = myCards
      .map((card) => `<div class="card-container">${renderBingoCard(card.gridData, drawnNumbers)}</div>`)
      .join('');
  }
};

const refreshShelf = () => {
  if (!playContainer || !cachedGame || cachedGame.status !== 'WAITING') return;
  cachedGame.cards = myCards;
  cachedGame.takenCardNumbers = Array.from(takenCardsList);
  syncShelfUI(playContainer, cachedGame);
  updateStat('wallet', Math.max(0, totalBalanceOf(cachedGame) + walletDelta));
};

const gridHasBingo = (grid, markedSet) => {
  const has = (num) => num === 0 || markedSet.has(num);

  for (let r = 0; r < 5; r++) if (grid[r].every((num) => has(num))) return true;
  for (let c = 0; c < 5; c++) {
    let match = true;
    for (let r = 0; r < 5; r++) {
      if (!has(grid[r][c])) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }

  let diag1 = true;
  let diag2 = true;
  for (let i = 0; i < 5; i++) {
    if (!has(grid[i][i])) diag1 = false;
    if (!has(grid[i][4 - i])) diag2 = false;
  }
  if (diag1 || diag2) return true;

  return has(grid[0][0]) && has(grid[0][4]) && has(grid[4][0]) && has(grid[4][4]);
};

const checkBingoOnCard = (grid) => gridHasBingo(grid, drawnNumbers);

// No BINGO button: claim the win automatically. The server still validates
// the card, so a wrong claim is rejected. After a rejected claim, wait for the
// next drawn number before trying again.
const autoCallBingo = async () => {
  if (cachedGame?.bingoMode === 'MANUAL') return;
  if (!autoPlayEnabled) return;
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

// One-tap buy: the card is shown immediately (the server grid is deterministic
// from game id + card number) while the purchase request runs in the
// background. If the request fails it is rolled back; a 409 leaves the number
// taken by the other player.
const pendingBuys = new Set();
const pendingCancels = new Set();

const buyCardNow = async (num) => {
  const maxCards = runtimeConfig.maxCardsPerGame || cachedGame?.settings?.maxCardsPerGame || 5;
  if (takenCardsList.has(num) || pendingBuys.has(num) || pendingCancels.has(num)) return;
  if (myCards.length >= maxCards) {
    showToast(`Card limit reached (${maxCards}). Tap one of your cards to release it.`, 'info');
    return;
  }
  if (!currentGameId) return;

  const price = Number(runtimeConfig.cardPrice ?? currentRoom?.price ?? 0);
  const provisional = {
    id: `pending-${num}`,
    cardNumber: num,
    gridData: generateCardGridFor(currentGameId, num),
    pending: true
  };

  pendingBuys.add(num);
  walletDelta -= price;
  myCards.push(provisional);
  refreshShelf();

  try {
    const result = await buyCard(num, activeRoomId);
    playSound('purchase');

    if (result.card) {
      const index = myCards.findIndex((card) => card.pending && card.cardNumber === num);
      if (index >= 0) myCards[index] = result.card;
      else myCards.push(result.card);
    }
    takenCardsList.add(num);
    if (result.user && cachedGame) cachedGame.user = result.user;

    showToast(`Card #${num} selected! Tap it again to release it.`, 'success');
  } catch (error) {
    const message = error?.response?.data?.error || 'Failed to buy card';
    showToast(message, 'error');

    myCards = myCards.filter((card) => !(card.pending && card.cardNumber === num));
    if (error?.response?.status === 409) {
      // Another player got it first: it stays taken.
      takenCardsList.add(num);
    }
  } finally {
    pendingBuys.delete(num);
    walletDelta += price;
    refreshShelf();
  }
};

// Tap a selected card again to release it. The cell and card clear at once,
// then the server refund is reconciled in the background.
const cancelCardNow = async (num) => {
  if (pendingCancels.has(num) || pendingBuys.has(num)) return;
  const index = myCards.findIndex((card) => card.cardNumber === num);
  if (index < 0 || myCards[index].pending) return;

  const card = myCards[index];
  const price = Number(runtimeConfig.cardPrice ?? currentRoom?.price ?? 0);
  pendingCancels.add(num);
  myCards.splice(index, 1);
  walletDelta += price;
  refreshShelf();

  try {
    const result = await cancelCard(num, activeRoomId);
    takenCardsList.delete(num);
    if (result.user && cachedGame) cachedGame.user = result.user;

    playSound('purchase');
    // The card goes back to the shelf without a popup.
  } catch (error) {
    myCards.splice(Math.min(index, myCards.length), 0, card);
    showToast(error?.response?.data?.error || 'Could not release this card.', 'error');
  } finally {
    pendingCancels.delete(num);
    walletDelta -= price;
    refreshShelf();
  }
};
const bindStaticEvents = (container) => {
  // Single delegated click handler per render (replaces hundreds of listeners).
  container.onclick = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target.closest('#btn-autoplay-toggle')) {
      autoPlayEnabled = !autoPlayEnabled;
      localStorage.setItem('relax_autoplay', String(autoPlayEnabled));
      showToast(
        autoPlayEnabled ? 'Auto play is on.' : 'Auto play is off. Press BINGO on a completed card.',
        'info'
      );
      if (playContainer && cachedGame) updatePlayUI(playContainer, cachedGame);
      return;
    }

    if (target.closest('#btn-voice-picker')) {
      const picker = document.getElementById('voice-picker');
      if (picker) picker.hidden = false;
      return;
    }

    if (target.closest('#btn-voice-close') || target.id === 'voice-picker') {
      const picker = document.getElementById('voice-picker');
      if (picker) picker.hidden = true;
      return;
    }

    const voiceOption = target.closest('.voice-option');
    if (voiceOption) {
      const id = voiceOption.dataset.voiceId;
      if (id) {
        setCallerVoice(id);
        previewCallerVoice(id);
        const list = voiceOption.closest('.voice-list');
        list?.querySelectorAll('.voice-option').forEach((option) => {
          const on = option === voiceOption;
          option.classList.toggle('selected', on);
          option.setAttribute('aria-checked', String(on));
        });
        const voiceBtn = document.getElementById('btn-voice-picker');
        if (voiceBtn) voiceBtn.title = `Caller voice: ${voiceLabel()}`;
      }
      return;
    }

    // Manual play (auto play off): tap a called number to mark or clear it.
    const bingoCell = target.closest('.bingo-cell');
    if (bingoCell && isManualPlay()) {
      const cardEl = bingoCell.closest('.card-container');
      const cardId = cardEl?.dataset.cardId;
      const num = Number(bingoCell.dataset.num);
      const card = cardId ? myCards.find((item) => item.id === cardId) : null;
      if (!card || !cardEl || card.isDisqualified || num === 0) return;
      if (!drawnNumbers.has(num)) {
        showToast('This number has not been called yet.', 'info');
        return;
      }
      const marks = manualMarksFor(cardId);
      if (marks.has(num)) marks.delete(num);
      else {
        marks.add(num);
        playSound('purchase');
      }
      bingoCell.classList.toggle('marked', marks.has(num));
      bingoCell.classList.remove('callable');
      const btn = cardEl.querySelector('.btn-claim-bingo');
      if (btn) {
        const submitted = submittedBingoClaims.has(cardId) || Boolean(card.isWinner);
        const claiming = pendingBingoClaims.has(cardId);
        btn.disabled = submitted || claiming || !gridHasBingo(card.gridData, marks);
      }
      return;
    }

    const selectCell = target.closest('.select-card-cell');
    if (selectCell) {
      const num = Number(selectCell.dataset.num);
      if (selectCell.classList.contains('selected')) {
        cancelCardNow(num);
      } else if (selectCell.classList.contains('taken')) {
        showToast('That card was already taken. Pick a free number.', 'warning');
      } else if (selectCell.classList.contains('locked')) {
        showToast('Card limit reached. Tap one of your cards to release it.', 'info');
      } else {
        buyCardNow(num);
      }
      return;
    }

    const bingoClaim = target.closest('.btn-claim-bingo');
    if (bingoClaim) {
      const cardId = bingoClaim.dataset.cardId;
      if (!cardId || pendingBingoClaims.has(cardId) || submittedBingoClaims.has(cardId)) return;
      pendingBingoClaims.add(cardId);
      bingoClaim.disabled = true;
      bingoClaim.textContent = 'Checking card...';
      void (async () => {
        try {
          const result = await callBingo(cardId);
          submittedBingoClaims.add(cardId);
          showToast(result.message || 'Bingo claim received. Checking for ties...', 'success');
          if (playContainer && cachedGame) updatePlayUI(playContainer, cachedGame);
        } catch (error) {
          const data = error?.response?.data;
          if (data?.code === 'FALSE_BINGO') {
            const card = myCards.find((item) => item.id === (data.cardId || cardId));
            if (card) card.isDisqualified = true;
            showToast(data.error, 'error');
            if (playContainer && cachedGame) updatePlayUI(playContainer, cachedGame);
          } else {
            showToast(data?.error || 'Could not submit your Bingo claim.', 'error');
            bingoClaim.disabled = false;
            bingoClaim.textContent = 'BINGO';
          }
        } finally {
          pendingBingoClaims.delete(cardId);
        }
      })();
      return;
    }

    const id = target.closest('button')?.id;
    if (!id) return;

    if (id === 'btn-back-lobby') {
      resetPlayToLobby();
      renderPlay(container);
    } else if (id === 'btn-disqualified') {
      myCards = [];
      if (cachedGame) cachedGame.cards = [];
      showToast('Skipping the rest of this game...', 'info');
      if (playContainer) updatePlayUI(playContainer, cachedGame);
    } else if (id === 'btn-retry-game') renderPlay(container);
    else if (id === 'btn-refresh-game') renderPlay(container);
    else if (id === 'btn-claim-streak') {
      const button = target.closest('button');
      if (button) {
        button.disabled = true;
        button.innerText = 'Claiming...';
      }
      claimStreak()
        .then((result) => {
          showToast(result.message || 'Streak claimed!', 'success');
          if (cachedGame && result.user) cachedGame.user = result.user;
          if (cachedStreak) cachedStreak = { ...cachedStreak, claimedToday: true, claimable: false };
          if (playContainer) renderPlay(playContainer);
        })
        .catch((error) => {
          showToast(error?.response?.data?.error || 'Could not claim the streak.', 'error');
          if (button) button.disabled = false;
        });
    }
  };
};

// The countdown is drawn as white minutes and gold seconds. The seconds span
// keeps its own colour even when only the text changes each tick.
function countdownMarkup(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value));
  if (!match) return value;
  return `<span id="cd-min">${match[1]}</span><span class="cd-colon" aria-hidden="true">:</span><span id="cd-sec">${match[2]}</span>`;
}

function setCountdownText(element, value) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value));
  const minutes = element.querySelector('#cd-min');
  const seconds = element.querySelector('#cd-sec');
  if (match && minutes && seconds) {
    minutes.textContent = match[1];
    seconds.textContent = match[2];
    return;
  }
  if (match) {
    // "Starting..." replaced the spans. Put the split markup back.
    element.innerHTML = countdownMarkup(value);
    return;
  }
  element.innerText = value;
}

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
      setCountdownText(timerEl, `${m}:${s}`);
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
  if (currentGameId && data.gameId !== currentGameId) return;
  takenCardsList.add(data.cardNumber);
  // Keep every number on the shelf; it turns "taken" (or stays pending for
  // the buyer whose own request is still in flight).
  if (playContainer && cachedGame && cachedGame.status === 'WAITING') {
    refreshShelf();
  }
});

// A selected card was released in the waiting room. Everyone sees the number
// become free again; if it was ours (another tab or this one), remove it from
// our card list and refresh the wallet.
socket.on('card_released', async (data) => {
  if (currentGameId && data.gameId !== currentGameId) return;
  takenCardsList.delete(data.cardNumber);

  const wasMine = myCards.some((card) => card.cardNumber === data.cardNumber);
  if (wasMine) {
    myCards = myCards.filter((card) => card.cardNumber !== data.cardNumber);
    pendingBingoClaims.delete(data.cardId);
    if (cachedGame) cachedGame.cards = myCards;
    try {
      const user = await getUser();
      if (cachedGame) cachedGame.user = user;
      updateStat('wallet', totalBalanceOf({ user }));
    } catch {
      // Non-fatal: the wallet refreshes on the next poll/change.
    }
  }

  if (cachedGame) cachedGame.takenCardNumbers = Array.from(takenCardsList);
  if (playContainer && cachedGame && cachedGame.status === 'WAITING') {
    refreshShelf();
  }
});

// The round did not start (too few players). The server refunded every card,
// so the player does not lose money for a game that never happened.
const onCardsRefunded = async (data) => {
  if (!data || (currentGameId && data.gameId && data.gameId !== currentGameId)) return;
  myCards = [];
  walletDelta = 0;
  manualMarks = new Map();
  pendingBingoClaims.clear();
  submittedBingoClaims.clear();
  if (cachedGame) {
    cachedGame.cards = [];
    cachedGame.prizePool = 0;
    cachedGame.playerCount = 0;
  }
  const amount = Number(data.refund || 0);
  if (amount > 0) showToast(`Round did not start. ${money(amount)} ETB refunded to your balance.`, 'info');
  try {
    const user = await getUser();
    if (cachedGame) cachedGame.user = user;
    updateStat('wallet', totalBalanceOf({ user }));
  } catch {
    // Non-fatal.
  }
  const container = document.getElementById('view-play');
  if (container && container.classList.contains('active')) renderPlay(container);
};

socket.on('cards_refunded', onCardsRefunded);

socket.on('number_drawn', (data) => {
  if (currentGameId !== data.gameId) return;
  // Reconnects can replay a tick; ignore a number we already have.
  if (drawnNumbers.has(data.number)) return;

  playNumberCall(data.number);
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

  document.querySelectorAll(`.bingo-cell[data-num="${data.number}"]`).forEach((cell) => {
    if (isManualPlay()) cell.classList.add('callable');
    else cell.classList.add('marked');
  });

  autoCallBingo();
});

socket.on('game_ended', async (data) => {
  if (currentGameId !== data.gameId) return;

  playBingoCall();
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
  // Lobby is open, or the round is for another stake room: ignore it.
  if (!activeRoomId) return;
  if (data?.roomId && data.roomId !== activeRoomId) return;
  stopLocalTimer();
  currentGameId = data?.gameId || null;
  myCards = [];
  walletDelta = 0;
  manualMarks = new Map();
  pendingBingoClaims.clear();
  submittedBingoClaims.clear();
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
    cachedGame.bingoMode = data.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO';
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

socket.on('game_mode_updated', (data) => {
  if (!cachedGame || currentGameId !== data.gameId) return;
  cachedGame.bingoMode = data.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO';
  const container = document.getElementById('view-play');
  if (container && container.classList.contains('active')) renderPlay(container);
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
  manualMarks = new Map();
  if (cachedGame) cachedGame.bingoMode = data.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO';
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
  document.querySelector('.celebration-overlay')?.remove();

  const winners = Array.isArray(data.winners) ? data.winners.filter(Boolean) : [];
  const hasWinner = winners.length > 0;
  const isSplit = winners.length > 1;

  // The player who did not win sees a quiet slate screen, not the gold win screen.
  const overlay = document.createElement('div');
  overlay.className = `celebration-overlay ${isMe ? 'is-win' : 'is-loss'}`;

  let badge = 'ROUND OVER';
  let headline = escapeHtml(data.message || 'No winner this round');
  let subline = 'Next round starts soon';
  if (hasWinner) {
    badge = isMe ? (isSplit ? 'YOU WON — SPLIT' : 'YOU WON') : `WINNER${isSplit ? 'S' : ''}`;
    headline = escapeHtml(winners.join(' & '));
    subline = isMe ? 'Your card is complete' : 'Better luck in the next round';
  }

  let winnerCardHtml = '';
  if (data.winningCard) {
    const drawnSet = new Set(data.drawnNumbers || []);
    winnerCardHtml = renderBingoCard(data.winningCard.gridData, drawnSet, true);
  }

  const lastBallHtml = Number(data.lastDrawnNumber) > 0
    ? `<div class="celebration-last-ball"><span class="last-ball-label">Last ball</span><span class="recent-ball">${data.lastDrawnNumber}</span></div>`
    : '';

  overlay.innerHTML = `
    <div class="celebration-panel" role="dialog" aria-modal="true" aria-label="${badge}">
      <header class="celebration-head">
        <span class="celebration-badge">${badge}</span>
        <h2 class="celebration-winner">${headline}</h2>
        <p class="celebration-sub">${subline}</p>
      </header>
      ${lastBallHtml}
      ${winnerCardHtml ? `<div class="celebration-card">${winnerCardHtml}</div>` : ''}
      <div class="celebration-footer">
        <button id="btn-close-celebration" class="btn celebration-continue">Continue</button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const close = () => {
    document.removeEventListener('keydown', onKey);
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    const container = document.getElementById('view-play');
    if (container && container.classList.contains('active')) renderPlay(container);
  };
  const onKey = (event) => {
    if (event.key === 'Escape') close();
  };

  overlay.querySelector('#btn-close-celebration')?.addEventListener('click', close);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  document.addEventListener('keydown', onKey);
  setTimeout(close, 9000);
};

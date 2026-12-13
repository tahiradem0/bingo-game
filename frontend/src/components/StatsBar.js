// Money always shows two decimals: no long floats like 78.79999999999998.
const money = (value) => Number(value || 0).toFixed(2);

const ICONS = {
  players: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
  prize: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 21h8"/><path d="M12 17v4"/><path d="M7 4h10v4a5 5 0 0 1-10 0V4Z"/><path d="M17 5h2a2 2 0 0 1 0 4h-2"/><path d="M7 5H5a2 2 0 0 0 0 4h2"/></svg>`,
  wallet: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12V8a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-4"/><path d="M21 12h-5a2 2 0 0 0 0 4h5v-4Z"/></svg>`,
  called: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>`
};

const tile = (key, label, value, extraClass = '') => `
  <div class="stat-item ${extraClass}">
    <div class="stat-head">
      <span class="stat-icon stat-icon-${key}">${ICONS[key]}</span>
      <span class="stat-label">${label}</span>
    </div>
    <span class="stat-value" id="stat-${key}">${value}</span>
  </div>
`;

export const renderStatsBar = (game, totalBalance) => {
  const playerCount = game?.playerCount || 0;
  const prizePool = game?.prizePool || 0;
  const calledCount = game?.drawnNumbers?.length || 0;

  return `
    <div class="stats-bar">
      ${tile('players', 'Players', playerCount)}
      ${tile('prize', 'Prize', `${money(prizePool)} <small>ETB</small>`, 'highlight')}
      ${tile('wallet', 'Wallet', money(totalBalance))}
      ${tile('called', 'Called', calledCount)}
    </div>
  `;
};

export const updateStat = (key, value) => {
  const el = document.getElementById(`stat-${key}`);
  if (!el) return;
  if (key === 'prize') {
    el.innerHTML = `${money(value)} <small>ETB</small>`;
  } else if (key === 'wallet') {
    el.innerText = money(value);
  } else {
    el.innerText = value;
  }
};

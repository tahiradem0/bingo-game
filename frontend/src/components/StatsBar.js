export const renderStatsBar = (game, totalBalance) => {
  const playerCount = game?.playerCount || 0;
  const prizePool = game?.prizePool || 0;
  const calledCount = game?.drawnNumbers?.length || 0;

  return `
    <div class="stats-bar">
      <div class="stat-item">
        <span class="stat-label">Players</span>
        <span class="stat-value" id="stat-players">${playerCount}</span>
      </div>
      <div class="stat-item highlight">
        <span class="stat-label">Derash</span>
        <span class="stat-value" id="stat-prize">${prizePool} <small>ETB</small></span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Wallet</span>
        <span class="stat-value" id="stat-wallet">${totalBalance.toFixed(2)}</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Called</span>
        <span class="stat-value" id="stat-called">${calledCount}</span>
      </div>
    </div>
  `;
};

export const updateStat = (key, value) => {
  const el = document.getElementById(`stat-${key}`);
  if (el) {
    if (key === 'prize') {
      el.innerHTML = `${value} <small>ETB</small>`;
    } else {
      el.innerText = value;
    }
  }
};

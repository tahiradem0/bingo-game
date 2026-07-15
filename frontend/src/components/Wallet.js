import { getUser } from '../api.js';

export const renderWallet = async (container) => {
  container.innerHTML = `<div class="glass wallet-card"><h2>Loading Wallet...</h2></div>`;
  
  try {
    const user = await getUser();
    const totalBalance = user.welcomeBonus + user.depositBalance + user.winningBalance;
    
    container.innerHTML = `
      <h1>Your Wallet</h1>
      
      <div class="glass wallet-card">
        <h2>Total Available</h2>
        <div class="balance-large">${totalBalance.toFixed(2)} ETB</div>
      </div>
      
      <div class="glass wallet-card" style="text-align: left;">
        <div class="balance-row">
          <span>Bonus (Play Only)</span>
          <strong style="color: var(--primary);">${user.welcomeBonus.toFixed(2)} ETB</strong>
        </div>
        <div class="balance-row">
          <span>Deposited</span>
          <strong>${user.depositBalance.toFixed(2)} ETB</strong>
        </div>
        <div class="balance-row">
          <span>Winnings (Withdrawable)</span>
          <strong style="color: var(--secondary);">${user.winningBalance.toFixed(2)} ETB</strong>
        </div>
      </div>
      
      <div class="glass wallet-card">
        <h2>Statistics</h2>
        <div class="balance-row">
          <span>Games Played</span>
          <strong>${user.gamesPlayed}</strong>
        </div>
      </div>
      
      <div class="glass wallet-card" style="margin-top: 15px; text-align: left; padding: 10px;">
        <h2 style="font-size: 1.2rem; margin-bottom: 10px; padding-left: 5px;">Recent Transactions</h2>
        <div id="tx-history-list" style="max-height: 250px; overflow-y: auto;">
          <div style="text-align: center; color: var(--text-muted);">Loading transactions...</div>
        </div>
      </div>
    `;
    
    // Fetch and render transactions
    setTimeout(async () => {
      try {
        const { getTransactions } = await import('../api.js');
        const txs = await getTransactions();
        const txList = document.getElementById('tx-history-list');
        if (txList) {
          if (txs.length === 0) {
            txList.innerHTML = `<div style="text-align: center; color: var(--text-muted); padding: 10px;">No transactions found.</div>`;
          } else {
            txList.innerHTML = txs.map(tx => {
              const date = new Date(tx.createdAt).toLocaleString();
              const isPositive = tx.type === 'DEPOSIT' || tx.type === 'WINNING';
              const sign = isPositive ? '+' : '-';
              const color = isPositive ? '#4cd964' : '#ff3b30';
              return `
                <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(255,255,255,0.1); padding: 8px 5px;">
                  <div>
                    <div style="font-weight: bold; font-size: 0.9rem;">${tx.type.replace('_', ' ')}</div>
                    <div style="font-size: 0.75rem; color: var(--text-muted);">${date}</div>
                  </div>
                  <div style="font-weight: bold; color: ${color};">
                    ${sign}${tx.amount.toFixed(2)}
                  </div>
                </div>
              `;
            }).join('');
          }
        }
      } catch (err) {
        console.error('Failed to load tx', err);
      }
    }, 0);
    
  } catch (error) {
    container.innerHTML = `<div class="glass wallet-card"><h2>Error loading wallet</h2></div>`;
  }
};

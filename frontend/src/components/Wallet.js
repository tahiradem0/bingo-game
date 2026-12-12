import { getUser, getTransactions, getWithdrawals, errorMessage } from '../api.js';

export const renderWallet = async (container) => {
  container.innerHTML = `<div class="glass wallet-card"><h2>Loading Wallet...</h2></div>`;

  try {
    const [user, transactions, withdrawals] = await Promise.all([
      getUser(),
      getTransactions(),
      getWithdrawals()
    ]);
    const totalBalance = user.welcomeBonus + user.depositBalance + user.winningBalance;
    const pendingWithdrawals = withdrawals.filter((item) => item.status === 'PENDING');

    container.innerHTML = `
      <h1>Your Wallet</h1>

      <div class="glass wallet-card">
        <h2>Total Available</h2>
        <div class="balance-large">${totalBalance.toFixed(2)} ETB</div>
        ${pendingWithdrawals.length > 0 ? `<p style="color: orange; font-weight: 700; margin-top: 8px;">${pendingWithdrawals.length} withdrawal pending approval</p>` : ''}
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
          <span>Rounds Played</span>
          <strong>${user.gamesPlayed}</strong>
        </div>
      </div>

      <div class="glass wallet-card" style="margin-top: 15px; text-align: left; padding: 10px;">
        <h2 style="font-size: 1.2rem; margin-bottom: 10px; padding-left: 5px;">Recent Transactions</h2>
        <div id="tx-history-list" style="max-height: 300px; overflow-y: auto;">
          ${
            transactions.length === 0
              ? `<div style="text-align: center; color: var(--text-muted); padding: 10px;">No transactions found.</div>`
              : transactions.map((tx) => {
                  const date = new Date(tx.createdAt).toLocaleString();
                  const isPositive = tx.type === 'DEPOSIT' || tx.type === 'WINNING';
                  const sign = isPositive ? '+' : '-';
                  const color = isPositive ? '#4cd964' : '#ff3b30';
                  const status = tx.status === 'PENDING' ? ' <span style="color: orange; font-size: 0.7rem;">(pending)</span>' : '';
                  return `
                    <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(255,255,255,0.1); padding: 8px 5px;">
                      <div>
                        <div style="font-weight: bold; font-size: 0.9rem;">${tx.type.replace('_', ' ')}${status}</div>
                        <div style="font-size: 0.75rem; color: var(--text-muted);">${date}</div>
                      </div>
                      <div style="font-weight: bold; color: ${color};">
                        ${sign}${Number(tx.amount).toFixed(2)}
                      </div>
                    </div>
                  `;
                }).join('')
          }
        </div>
      </div>
    `;
  } catch (error) {
    container.innerHTML = `
      <div class="glass wallet-card">
        <h2>Error loading wallet</h2>
        <p style="margin: 10px 0;">${errorMessage(error)}</p>
        <button class="btn" onclick="window.location.reload()">Retry</button>
      </div>
    `;
  }
};

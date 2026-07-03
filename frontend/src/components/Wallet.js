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
    `;
  } catch (error) {
    container.innerHTML = `<div class="glass wallet-card"><h2>Error loading wallet</h2></div>`;
  }
};

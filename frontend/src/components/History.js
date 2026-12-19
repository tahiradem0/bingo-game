import { getTransactions, getRecentWinners, errorMessage } from '../api.js';
import { showToast, escapeHtml } from '../utils.js';

const money = (value) => Number(value || 0).toFixed(2);

const TYPE_LABELS = {
  DEPOSIT: 'Deposit',
  WITHDRAW: 'Withdrawal',
  BUY_CARD: 'Card purchase',
  WINNING: 'Game win',
  FEE: 'Fee',
  BONUS: 'Bonus',
  REFERRAL: 'Referral reward'
};

const POSITIVE_TYPES = new Set(['DEPOSIT', 'WINNING', 'BONUS', 'REFERRAL']);

export const renderHistory = async (container) => {
  container.innerHTML = `
    <div class="history-page">
      <div class="page-head">
        <h1>History</h1>
      </div>
      <div class="panel-card">
        <span class="panel-label">Recent winners</span>
        <div class="winners-list"><div class="empty-note">Loading winners...</div></div>
      </div>
      <div class="panel-card">
        <span class="panel-label">Your transactions</span>
        <div class="history-list"><div class="empty-note">Loading history...</div></div>
      </div>
    </div>
  `;

  const winnersList = container.querySelector('.winners-list');
  const list = container.querySelector('.history-list');

  const loadWinners = async () => {
    try {
      const winners = await getRecentWinners();
      if (!winnersList) return;
      if (!Array.isArray(winners) || winners.length === 0) {
        winnersList.innerHTML = '<div class="empty-note">No winners yet.</div>';
        return;
      }
      winnersList.innerHTML = winners
        .slice(0, 10)
        .map((winner, index) => {
          const date = winner.endedAt ? new Date(winner.endedAt).toLocaleString() : '';
          const room = winner.cardPrice > 0 ? ` · ${money(winner.cardPrice)} ETB room` : '';
          return `
            <div class="history-row winner-row">
              <div class="winner-left">
                <span class="winner-rank">${index + 1}</span>
                <div class="history-row-main">
                  <span class="history-type">${escapeHtml(winner.name || 'A player')}</span>
                  <span class="history-date">${date}${room}</span>
                </div>
              </div>
              <span class="history-amount plus">+${money(winner.prize)} <small>ETB</small></span>
            </div>
          `;
        })
        .join('');
    } catch (error) {
      if (winnersList) {
        winnersList.innerHTML = `<div class="empty-note">${errorMessage(error, 'Could not load winners.')}</div>`;
      }
    }
  };

  const loadTransactions = async () => {
    try {
      const transactions = await getTransactions();
      if (!list) return;
      if (!Array.isArray(transactions) || transactions.length === 0) {
        list.innerHTML = '<div class="empty-note">No transactions yet.</div>';
        return;
      }
      list.innerHTML = transactions
        .map((tx) => {
          const type = String(tx.type || '').toUpperCase();
          const positive = POSITIVE_TYPES.has(type);
          const sign = positive ? '+' : '-';
          const date = new Date(tx.createdAt).toLocaleString();
          const pending = tx.status === 'PENDING';
          const failed = tx.status === 'FAILED';
          return `
            <div class="history-row">
              <div class="history-row-main">
                <span class="history-type">${TYPE_LABELS[type] || type.replace('_', ' ')}</span>
                <span class="history-date">${date}${pending ? ' · Pending' : failed ? ' · Failed' : ''}</span>
              </div>
              <span class="history-amount ${positive ? 'plus' : 'minus'}${failed ? ' failed' : ''}">
                ${sign}${money(tx.amount)} <small>ETB</small>
              </span>
            </div>
          `;
        })
        .join('');
    } catch (error) {
      if (list) list.innerHTML = `<div class="empty-note">${errorMessage(error, 'Could not load history.')}</div>`;
      showToast(errorMessage(error, 'Could not load history.'), 'error');
    }
  };

  await Promise.all([loadWinners(), loadTransactions()]);
};

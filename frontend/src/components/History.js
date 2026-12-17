import { getTransactions, errorMessage } from '../api.js';
import { showToast } from '../utils.js';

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
    <div class="page-head">
      <h1>History</h1>
    </div>
    <div class="panel-card">
      <div class="history-list"><div class="empty-note">Loading history...</div></div>
    </div>
  `;

  try {
    const transactions = await getTransactions();
    const list = container.querySelector('.history-list');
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
    const list = container.querySelector('.history-list');
    if (list) list.innerHTML = `<div class="empty-note">${errorMessage(error, 'Could not load history.')}</div>`;
    showToast(errorMessage(error, 'Could not load history.'), 'error');
  }
};

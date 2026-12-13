import { getUser, getTransactions, getWithdrawals, getReferral, errorMessage } from '../api.js';
import { showToast, escapeHtml } from '../utils.js';

const money = (value) => Number(value || 0).toFixed(2);

const statusBadge = (status) => {
  const value = String(status || 'PENDING').toUpperCase();
  const label = value === 'COMPLETED' ? 'Paid' : value === 'FAILED' ? 'Rejected' : 'Pending';
  return `<span class="wd-status ${value.toLowerCase()}">${label}</span>`;
};

export const renderWallet = async (container) => {
  container.innerHTML = `<div class="glass wallet-card"><h2>Loading Wallet...</h2></div>`;

  try {
    const [userResult, transactionsResult, withdrawalsResult, referralResult] = await Promise.allSettled([
      getUser(),
      getTransactions(),
      getWithdrawals(),
      getReferral()
    ]);
    if (userResult.status !== 'fulfilled') throw userResult.reason;

    const user = userResult.value;
    const transactions = transactionsResult.status === 'fulfilled' ? transactionsResult.value : [];
    const withdrawals = withdrawalsResult.status === 'fulfilled' ? withdrawalsResult.value : [];
    const referral = referralResult.status === 'fulfilled' ? referralResult.value : null;

    const totalBalance = user.welcomeBonus + user.depositBalance + user.winningBalance;
    const pendingWithdrawals = withdrawals.filter((item) => item.status === 'PENDING');
    const rolloverRemaining = Number(user.rolloverRemaining || 0);
    const wagerDone = Math.min(Number(user.totalWagered || 0), Number(user.wagerRequired || 0));
    const wagerPct =
      Number(user.wagerRequired || 0) > 0
        ? Math.min(100, (wagerDone / Number(user.wagerRequired)) * 100)
        : 100;

    const withdrawalCards = withdrawals
      .slice(0, 8)
      .map((item) => {
        const meta = item.metadata || {};
        const net = Number(meta.finalAmount ?? item.amount).toFixed(2);
        const ref = meta.telebirrRef || item.reference || '-';
        return `
          <div class="wd-row">
            <div class="wd-row-main">
              <span class="wd-row-amount">${money(item.amount)} ETB</span>
              ${statusBadge(item.status)}
            </div>
            <div class="wd-row-meta">
              <span>Net <b>${net} ETB</b></span>
              <span>Ref <b>${escapeHtml(ref)}</b></span>
              <span>${new Date(item.createdAt).toLocaleDateString()}</span>
            </div>
          </div>
        `;
      })
      .join('');

    container.innerHTML = `
      <h1>Your Wallet</h1>

      <div class="glass wallet-card wallet-hero">
        <span class="wallet-hero-label">Total available</span>
        <div class="balance-large">${money(totalBalance)} <small>ETB</small></div>
        ${pendingWithdrawals.length > 0 ? `<p class="wallet-pending">${pendingWithdrawals.length} withdrawal pending approval</p>` : ''}
      </div>

      <div class="glass wallet-card" style="text-align: left;">
        <div class="balance-row">
          <span>Bonus (play only)</span>
          <strong style="color: var(--primary);">${money(user.welcomeBonus)} ETB</strong>
        </div>
        <div class="balance-row">
          <span>Deposited</span>
          <strong>${money(user.depositBalance)} ETB</strong>
        </div>
        <div class="balance-row">
          <span>Winnings</span>
          <strong style="color: var(--accent);">${money(user.winningBalance)} ETB</strong>
        </div>
        ${
          rolloverRemaining > 0
            ? `<div class="wager-lock">
                 <div class="wager-lock-head">
                   <span>Bonus play-through</span>
                   <b>${money(wagerDone)} / ${money(user.wagerRequired)} ETB</b>
                 </div>
                 <div class="wager-bar"><div class="wager-bar-fill" style="width:${wagerPct.toFixed(1)}%"></div></div>
                 <p>${money(user.lockedWinning || 0)} ETB of winnings unlock after ${money(rolloverRemaining)} ETB more wagering.</p>
               </div>`
            : ''
        }
      </div>

      <div class="glass wallet-card">
        <h2>Statistics</h2>
        <div class="balance-row">
          <span>Rounds played</span>
          <strong>${user.gamesPlayed}</strong>
        </div>
        <div class="balance-row">
          <span>Total wagered</span>
          <strong>${money(user.totalWagered)} ETB</strong>
        </div>
        <div class="balance-row">
          <span>Daily streak</span>
          <strong>🔥 ${user.loginStreak || 0} days</strong>
        </div>
      </div>

      ${
        referral
          ? `<div class="glass wallet-card referral-card">
               <div class="referral-head">
                 <h2>Invite friends</h2>
                 <span class="referral-earn">${money(referral.earnings)} ETB earned</span>
               </div>
               <p class="referral-sub">Earn <b>${money(referral.bonus)} ETB</b> when a friend deposits at least <b>${money(referral.minDeposit)} ETB</b>${
                 Number(referral.commissionPct) > 0 ? `, plus ${money(referral.commissionPct)}% of their deposits` : ''
               }.</p>
               <div class="referral-code-row">
                 <code>${escapeHtml(referral.code || '—')}</code>
                 <button id="btn-copy-referral" class="btn">Copy link</button>
               </div>
               <div class="referral-stats">
                 <span><b>${referral.invited || 0}</b> invited</span>
                 <span><b>${referral.rewarded || 0}</b> rewarded</span>
                 ${
                   Number(referral.maxPerUser) > 0
                     ? `<span>Cap <b>${money(referral.maxPerUser)} ETB</b></span>`
                     : ''
                 }
               </div>
             </div>`
          : ''
      }

      <div class="glass wallet-card" style="text-align: left;">
        <div class="wd-head">
          <h2>Withdrawals</h2>
          <span>${withdrawals.length} request${withdrawals.length === 1 ? '' : 's'}</span>
        </div>
        <div class="wd-list">
          ${
            withdrawals.length === 0
              ? `<div class="wd-empty">No withdrawal requests yet.</div>`
              : withdrawalCards
          }
        </div>
      </div>

      <div class="glass wallet-card" style="margin-top: 15px; text-align: left; padding: 10px;">
        <h2 style="font-size: 1.2rem; margin-bottom: 10px; padding-left: 5px;">Recent transactions</h2>
        <div id="tx-history-list" style="max-height: 300px; overflow-y: auto;">
          ${
            transactions.length === 0
              ? `<div style="text-align: center; color: var(--text-muted); padding: 10px;">No transactions found.</div>`
              : transactions
                  .map((tx) => {
                    const date = new Date(tx.createdAt).toLocaleString();
                    const isPositive = tx.type === 'DEPOSIT' || tx.type === 'WINNING' || tx.type === 'BONUS' || tx.type === 'REFERRAL';
                    const sign = isPositive ? '+' : '-';
                    const color = isPositive ? '#4cd964' : '#ff3b30';
                    const status =
                      tx.status === 'PENDING'
                        ? ' <span style="color: orange; font-size: 0.7rem;">(pending)</span>'
                        : '';
                    return `
                    <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(255,255,255,0.1); padding: 8px 5px;">
                      <div>
                        <div style="font-weight: bold; font-size: 0.9rem;">${tx.type.replace('_', ' ')}${status}</div>
                        <div style="font-size: 0.75rem; color: var(--text-muted);">${date}</div>
                      </div>
                      <div style="font-weight: bold; color: ${color};">
                        ${sign}${money(tx.amount)}
                      </div>
                    </div>
                  `;
                  })
                  .join('')
          }
        </div>
      </div>
    `;

    document.getElementById('btn-copy-referral')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const value = referral?.link || referral?.code || '';
      if (!value) return showToast('Referral code is not ready yet.', 'error');
      try {
        await navigator.clipboard.writeText(value);
        button.innerText = 'Copied ✓';
        showToast('Referral link copied. Share it with friends!', 'success');
        setTimeout(() => {
          button.innerText = 'Copy link';
        }, 2000);
      } catch {
        showToast(value, 'info');
      }
    });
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

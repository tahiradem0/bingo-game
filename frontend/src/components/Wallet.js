import { getUser, getWithdrawals, getReferral, errorMessage } from '../api.js';
import { showToast, escapeHtml } from '../utils.js';
import { renderDeposit, renderWithdraw } from './Transactions.js';

const money = (value) => Number(value || 0).toFixed(2);

const statusBadge = (status) => {
  const value = String(status || 'PENDING').toUpperCase();
  const label = value === 'COMPLETED' ? 'Paid' : value === 'FAILED' ? 'Rejected' : 'Pending';
  return `<span class="wd-status ${value.toLowerCase()}">${label}</span>`;
};

const openTxn = (container, kind) => {
  container.innerHTML = `
    <div class="sub-screen">
      <div class="sub-head">
        <button id="btn-txn-back" class="room-back" type="button" aria-label="Back to wallet">‹</button>
        <h2>${kind === 'deposit' ? 'Deposit' : 'Withdraw'}</h2>
      </div>
      <div id="txn-root"></div>
    </div>
  `;
  const root = container.querySelector('#txn-root');
  container.querySelector('#btn-txn-back')?.addEventListener('click', () => renderWallet(container));
  if (kind === 'deposit') renderDeposit(root);
  else renderWithdraw(root);
};

export const renderWallet = async (container) => {
  container.innerHTML = `
    <div class="page-head"><h1>Wallet</h1></div>
    <div class="panel-card"><div class="empty-note">Loading wallet...</div></div>
  `;

  try {
    const [user, withdrawalsResult, referralResult] = await Promise.allSettled([
      getUser(),
      getWithdrawals(),
      getReferral()
    ]);
    if (user.status !== 'fulfilled') throw user.reason;

    const account = user.value;
    const withdrawals =
      withdrawalsResult.status === 'fulfilled' && Array.isArray(withdrawalsResult.value)
        ? withdrawalsResult.value
        : [];
    const referral = referralResult.status === 'fulfilled' ? referralResult.value : null;

    const totalBalance =
      Number(account.welcomeBonus || 0) +
      Number(account.depositBalance || 0) +
      Number(account.winningBalance || 0);
    const pendingWithdrawals = withdrawals.filter((item) => item.status === 'PENDING');
    const rolloverRemaining = Number(account.rolloverRemaining || 0);
    const wagerDone = Math.min(Number(account.totalWagered || 0), Number(account.wagerRequired || 0));
    const wagerPct =
      Number(account.wagerRequired || 0) > 0
        ? Math.min(100, (wagerDone / Number(account.wagerRequired)) * 100)
        : 100;

    const withdrawalRows = withdrawals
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
      <div class="wallet-page">
        <div class="total-balance-card">
          <span class="total-balance-label">TOTAL BALANCE</span>
          <div class="total-balance-value">Br ${money(totalBalance)}</div>
          ${pendingWithdrawals.length > 0 ? `<p class="wallet-pending">${pendingWithdrawals.length} withdrawal pending approval</p>` : ''}
        </div>

        <div class="wallet-actions">
          <button id="btn-open-deposit" class="btn wallet-action deposit" type="button">Deposit</button>
          <button id="btn-open-withdraw" class="btn wallet-action withdraw" type="button">Withdraw</button>
        </div>

        <div class="balance-tiles">
          <div class="balance-tile">
            <span>MAIN</span>
            <strong>Br ${money(account.winningBalance)}</strong>
          </div>
          <div class="balance-tile">
            <span>BONUS</span>
            <strong>Br ${money(account.welcomeBonus)}</strong>
          </div>
          <div class="balance-tile">
            <span>DEPOSITED</span>
            <strong>Br ${money(account.depositBalance)}</strong>
          </div>
        </div>

        ${
          rolloverRemaining > 0
            ? `<div class="panel-card">
                 <span class="panel-label">BONUS PLAY-THROUGH</span>
                 <div class="wager-lock-head">
                   <span>Progress</span>
                   <b>${money(wagerDone)} / ${money(account.wagerRequired)} ETB</b>
                 </div>
                 <div class="wager-bar"><div class="wager-bar-fill" style="width:${wagerPct.toFixed(1)}%"></div></div>
                 <p class="panel-note">${money(account.lockedWinning || 0)} ETB of winnings unlock after ${money(rolloverRemaining)} ETB more wagering.</p>
               </div>`
            : ''
        }

        ${
          referral
            ? `<div class="panel-card referral-card">
                 <div class="referral-head">
                   <span class="panel-label">INVITE FRIENDS</span>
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

        <div class="panel-card">
          <div class="panel-head">
            <span class="panel-label">WITHDRAWALS</span>
            <span class="panel-count">${withdrawals.length} request${withdrawals.length === 1 ? '' : 's'}</span>
          </div>
          <div class="wd-list">
            ${withdrawals.length === 0 ? '<div class="empty-note">No withdrawal requests yet.</div>' : withdrawalRows}
          </div>
        </div>
      </div>
    `;

    document.getElementById('btn-open-deposit')?.addEventListener('click', () => openTxn(container, 'deposit'));
    document.getElementById('btn-open-withdraw')?.addEventListener('click', () => openTxn(container, 'withdraw'));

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
      <div class="page-head"><h1>Wallet</h1></div>
      <div class="panel-card">
        <div class="empty-note">${errorMessage(error)}</div>
        <button class="btn" id="btn-retry-wallet" style="margin-top: 14px;">Retry</button>
      </div>
    `;
    document.getElementById('btn-retry-wallet')?.addEventListener('click', () => renderWallet(container));
  }
};

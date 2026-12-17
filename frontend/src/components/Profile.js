import { getUser, getTransactions, getReferral, errorMessage } from '../api.js';
import { showToast, escapeHtml } from '../utils.js';

const money = (value) => Number(value || 0).toFixed(2);

const isMuted = () => localStorage.getItem('joybingo_muted') === 'true';

export const renderProfile = async (container) => {
  container.innerHTML = `
    <div class="page-head">
      <h1>Profile</h1>
    </div>
    <div class="panel-card"><div class="empty-note">Loading profile...</div></div>
  `;

  try {
    const [user, transactionsRes, referralRes] = await Promise.all([
      getUser(),
      getTransactions().catch(() => []),
      getReferral().catch(() => null)
    ]);

    const transactions = Array.isArray(transactionsRes) ? transactionsRes : [];
    const referral = referralRes || {};

    const totalBalance =
      Number(user.winningBalance || 0) +
      Number(user.welcomeBonus || 0) +
      Number(user.depositBalance || 0);
    const totalWithdrawal = transactions
      .filter((tx) => tx.type === 'WITHDRAW' && tx.status === 'COMPLETED')
      .reduce((sum, tx) => sum + Number(tx.amount || 0), 0);
    const gamesWon = transactions.filter((tx) => tx.type === 'WINNING').length;
    const totalInvites = Number(referral.invited || 0);

    const displayName = user.username
      ? `@${user.username}`
      : [user.firstName, user.lastName].filter(Boolean).join(' ') || 'Relax Bingo player';
    const initial = (user.username || user.firstName || 'R').charAt(0).toUpperCase();
    const phone = user.phoneNumber || 'No phone number yet';

    container.innerHTML = `
      <div class="profile-page">
        <div class="panel-card account-card">
          <span class="panel-label">ACCOUNT</span>
          <div class="account-row">
            <div class="account-avatar" aria-hidden="true">${escapeHtml(initial)}</div>
            <div class="account-info">
              <div class="account-name">${escapeHtml(displayName)}</div>
              <div class="account-phone">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.3 1.8.6 2.7a2 2 0 0 1-.5 2.1L8 9.7a16 16 0 0 0 6 6l1.2-1.2a2 2 0 0 1 2.1-.5c.9.3 1.8.5 2.7.6a2 2 0 0 1 1.7 2Z"/></svg>
                <span>${escapeHtml(phone)}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="total-balance-card">
          <span class="total-balance-label">TOTAL BALANCE</span>
          <div class="total-balance-value">Br ${money(totalBalance)}</div>
        </div>

        <div class="balance-tiles">
          <div class="balance-tile">
            <span>MAIN</span>
            <strong>Br ${money(user.winningBalance)}</strong>
          </div>
          <div class="balance-tile">
            <span>BONUS</span>
            <strong>Br ${money(user.welcomeBonus)}</strong>
          </div>
          <div class="balance-tile">
            <span>DEPOSITED</span>
            <strong>Br ${money(user.depositBalance)}</strong>
          </div>
        </div>

        <div class="panel-card">
          <span class="panel-label">STATS</span>
          <div class="stat-row">
            <span class="stat-row-left">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18"/></svg>
              Total Withdrawal
            </span>
            <strong>Br ${money(totalWithdrawal)}</strong>
          </div>
          <div class="stat-row">
            <span class="stat-row-left">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 21h8"/><path d="M12 17v4"/><path d="M7 4h10v4a5 5 0 0 1-10 0V4Z"/><path d="M17 5h2a2 2 0 0 1 0 4h-2"/><path d="M7 5H5a2 2 0 0 0 0 4h2"/></svg>
              Games Won
            </span>
            <strong>${gamesWon}</strong>
          </div>
          <div class="stat-row">
            <span class="stat-row-left">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12v9H4v-9"/><path d="M2 7h20v5H2z"/><path d="M12 22V7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7Z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7Z"/></svg>
              Total Invites
            </span>
            <strong>${totalInvites}</strong>
          </div>
        </div>

        <div class="panel-card">
          <span class="panel-label">SETTINGS</span>
          <div class="stat-row sound-row">
            <span class="stat-row-left">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M1 14h6"/><path d="M9 8h6"/><path d="M17 16h6"/></svg>
              Sound
            </span>
            <button id="btn-profile-sound" class="switch-btn ${isMuted() ? '' : 'on'}" type="button" role="switch" aria-checked="${isMuted() ? 'false' : 'true'}">
              ${isMuted() ? 'OFF' : 'ON'}
            </button>
          </div>
        </div>
      </div>
    `;

    document.getElementById('btn-profile-sound')?.addEventListener('click', (event) => {
      const button = event.currentTarget;
      const nextMuted = !isMuted();
      localStorage.setItem('joybingo_muted', String(nextMuted));
      button.classList.toggle('on', !nextMuted);
      button.setAttribute('aria-checked', String(!nextMuted));
      button.textContent = nextMuted ? 'OFF' : 'ON';
      showToast(nextMuted ? 'Sound is off.' : 'Sound is on.', 'info');
    });
  } catch (error) {
    container.innerHTML = `
      <div class="page-head"><h1>Profile</h1></div>
      <div class="panel-card">
        <div class="empty-note">${errorMessage(error, 'Could not load profile.')}</div>
        <button class="btn" id="btn-retry-profile" style="margin-top: 14px;">Retry</button>
      </div>
    `;
    document.getElementById('btn-retry-profile')?.addEventListener('click', () => renderProfile(container));
  }
};

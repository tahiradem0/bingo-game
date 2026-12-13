import api, {
  adminLogin,
  adminLogout,
  getAdminStats,
  getAdminPayouts,
  approvePayout,
  rejectPayout,
  errorMessage,
  getApiBaseUrl
} from './api.js';
import { showToast } from './utils.js';

let controlsBound = false;
let liveTimer = null;
let refreshing = false;

// Live dashboard: pull fresh numbers every few seconds, but never while the
// page is hidden or while a previous refresh is still running.
const refreshDashboard = async () => {
  if (refreshing) return;
  if (document.getElementById('app')?.style.display === 'none') return;
  if (document.hidden) return;
  refreshing = true;
  try {
    const stats = await getAdminStats();
    renderStats(stats);
    await Promise.allSettled([fetchHistory(), fetchPayouts()]);
  } catch {
    // Keep the last good numbers on screen.
  } finally {
    refreshing = false;
  }
};

const startLive = () => {
  stopLive();
  liveTimer = setInterval(refreshDashboard, 8000);
};

const stopLive = () => {
  if (liveTimer) clearInterval(liveTimer);
  liveTimer = null;
};

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);

const showLogin = (message) => {
  stopLive();
  document.getElementById('login-screen').style.display = 'flex';
  document.getElementById('app').style.display = 'none';
  const passwordInput = document.getElementById('input-admin-secret');
  if (passwordInput) passwordInput.value = '';
  if (message) {
    const error = document.getElementById('login-error');
    error.innerText = message;
    error.style.display = 'block';
  }
};

const showDashboard = () => {
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('app').style.display = 'block';
};

const attemptLogin = async (password) => {
  const error = document.getElementById('login-error');
  error.style.display = 'none';

  try {
    await adminLogin(password);
    const stats = await getAdminStats();
    showDashboard();
    renderStats(stats);
    fetchHistory();
    fetchPayouts();
    if (!controlsBound) bindControls();
    startLive();
  } catch (loginError) {
    adminLogout();
    showLogin(errorMessage(loginError, 'Invalid admin password.'));
  }
};

const bindControls = () => {
  controlsBound = true;

  document.getElementById('btn-logout')?.addEventListener('click', () => {
    adminLogout();
    showLogin();
  });

  document.getElementById('btn-force-start')?.addEventListener('click', async () => {
    try {
      await api.post('/admin/force-start');
      showToast('Game forced to start!', 'success');
    } catch (error) {
      showToast(errorMessage(error, 'Failed to force start'), 'error');
    }
  });

  document.getElementById('btn-ping')?.addEventListener('click', async () => {
    try {
      const response = await api.get('/admin/ping');
      showToast(response.data.message || 'Server awake!', 'success');
    } catch (error) {
      showToast(errorMessage(error, 'Failed to ping server'), 'error');
    }
  });

  document.getElementById('btn-broadcast')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const message = document.getElementById('broadcast-msg').value;
    const imageUrl = document.getElementById('broadcast-img').value;
    const videoUrl = document.getElementById('broadcast-vid').value;
    const file = document.getElementById('broadcast-file').files[0];

    if (!message && !imageUrl && !videoUrl && !file) {
      return showToast('Please enter a message, upload a file, or provide a URL.', 'error');
    }

    button.disabled = true;
    button.innerText = 'Broadcasting...';

    try {
      let payload;
      let headers = {};
      if (file) {
        payload = new FormData();
        if (message) payload.append('message', message);
        if (imageUrl) payload.append('imageUrl', imageUrl);
        if (videoUrl) payload.append('videoUrl', videoUrl);
        payload.append('file', file);
        headers = { 'Content-Type': 'multipart/form-data' };
      } else {
        payload = { message, imageUrl, videoUrl };
      }

      const response = await api.post('/admin/broadcast', payload, { headers });
      showToast(response.data.message, 'success');
      document.getElementById('broadcast-msg').value = '';
      document.getElementById('broadcast-img').value = '';
      document.getElementById('broadcast-vid').value = '';
    } catch (error) {
      showToast(errorMessage(error, 'Failed to broadcast'), 'error');
    } finally {
      button.disabled = false;
      button.innerText = '🚀 Send Broadcast Now';
    }
  });

  document.getElementById('btn-save-settings')?.addEventListener('click', async () => {
    const payload = {
      gameIntervalSec: document.getElementById('input-interval').value,
      drawIntervalSec: document.getElementById('input-draw-interval').value,
      maxCardsPerGame: document.getElementById('input-max-cards').value,
      cardPrice: document.getElementById('input-card-price').value,
      platformFeePct: document.getElementById('input-platform-fee').value,
      withdrawalFee: document.getElementById('input-withdrawal-fee').value,
      minWithdrawal: document.getElementById('input-min-withdrawal').value,
      minGamesPlayed: document.getElementById('input-min-games').value,
      welcomeBonus: document.getElementById('input-welcome-bonus').value
    };

    const autoMessage = document.getElementById('auto-broadcast-msg').value;
    const autoImage = document.getElementById('auto-broadcast-img').value;
    const autoVideo = document.getElementById('auto-broadcast-vid').value;
    const autoTime = document.getElementById('input-auto-time').value;
    const autoFile = document.getElementById('auto-broadcast-file').files[0];

    try {
      let response;
      if (autoFile) {
        const form = new FormData();
        for (const [key, value] of Object.entries(payload)) form.append(key, value);
        if (autoMessage) form.append('autoAdvertMessage', autoMessage);
        if (autoImage) form.append('autoAdvertImageUrl', autoImage);
        if (autoVideo) form.append('autoAdvertVideoUrl', autoVideo);
        if (autoTime) form.append('autoAdvertTime', autoTime);
        form.append('file', autoFile);
        response = await api.post('/admin/settings', form, {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
      } else {
        response = await api.post('/admin/settings', {
          ...payload,
          autoAdvertMessage: autoMessage || null,
          autoAdvertImageUrl: autoImage || null,
          autoAdvertVideoUrl: autoVideo || null,
          autoAdvertTime: autoTime || null
        });
      }
      renderStats({ ...(await getAdminStats()), settings: response.data });
      showToast('Settings saved successfully.', 'success');
    } catch (error) {
      showToast(errorMessage(error, 'Failed to save settings'), 'error');
    }
  });

  document.getElementById('btn-refresh-payouts')?.addEventListener('click', fetchPayouts);
};

const fetchHistory = async () => {
  try {
    const { data: history } = await api.get('/admin/history');
    const tbody = document.getElementById('history-table-body');
    if (!tbody) return;

    if (!history || history.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="padding: 10px; text-align: center; color: #888;">No games played yet.</td></tr>';
      return;
    }

    tbody.innerHTML = history.map((game) => `
      <tr style="border-bottom: 1px solid #222;">
        <td style="padding: 10px; font-family: monospace; color: #888;">#${escapeHtml(game.id.length > 12 ? game.id.split('-')[0] : game.id)}</td>
        <td style="padding: 10px;">${new Date(game.endTime).toLocaleString()}</td>
        <td style="padding: 10px; font-weight: bold; color: #fff;">${game.winningNumber ?? '-'}</td>
        <td style="padding: 10px; color: #4ade80;">${Number(game.prizePool).toFixed(2)} ETB</td>
        <td style="padding: 10px;">
          ${game.winners.map((winner) => `<span style="background: #333; padding: 2px 6px; border-radius: 4px; font-size: 0.8rem; margin-right: 4px;">@${escapeHtml(winner.username || winner.firstName || 'player')}${winner.prize != null ? ` <span style="color: #4ade80;">${Number(winner.prize).toFixed(2)} ETB</span>` : ''}</span>`).join('') || '-'}
        </td>
      </tr>
    `).join('');
  } catch (error) {
    console.error('Failed to fetch history', error);
  }
};

const fetchPayouts = async () => {
  const list = document.getElementById('payouts-list');
  if (!list) return;

  try {
    const payouts = await getAdminPayouts('PENDING');
    if (!payouts || payouts.length === 0) {
      list.innerHTML = '<div class="payout-empty">No pending withdrawals.</div>';
      return;
    }

    list.innerHTML = payouts.map((payout) => {
      const user = payout.user || {};
      const name =
        (user.username ? `@${user.username}` : [user.firstName, user.lastName].filter(Boolean).join(' ')) ||
        user.telegramId ||
        'Player';
      const net = Number(payout.netAmount ?? payout.amount).toFixed(2);
      const gross = Number(payout.amount).toFixed(2);
      const fee = Number(payout.fee || 0).toFixed(2);
      return `
        <div class="payout-card" data-payout-id="${escapeHtml(payout.id)}">
          <div class="payout-top">
            <span class="payout-user">${escapeHtml(name)}</span>
            <span class="payout-amount">${net} ETB</span>
          </div>
          <div class="payout-meta">
            <span>Phone: <b>${escapeHtml(payout.payoutPhone || '-')}</b></span>
            <span>Name: <b>${escapeHtml(payout.payoutName || '-')}</b></span>
            <span>${new Date(payout.createdAt).toLocaleString()}</span>
          </div>
          <div class="payout-fee">Gross ${gross} ETB · Fee ${fee} ETB</div>
          <div class="payout-actions">
            <button class="btn btn-paid">Mark paid</button>
            <button class="btn btn-reject">Reject</button>
          </div>
        </div>
      `;
    }).join('');

    list.querySelectorAll('.btn-paid').forEach((button) => {
      button.addEventListener('click', async () => {
        const card = button.closest('.payout-card');
        const id = card?.getAttribute('data-payout-id');
        if (!id) return;
        if (!confirm('Confirm that you have sent the NET amount to this Telebirr number.')) return;
        button.disabled = true;
        try {
          await approvePayout(id);
          showToast('Marked as paid.', 'success');
          fetchPayouts();
        } catch (error) {
          showToast(errorMessage(error, 'Failed to approve payout'), 'error');
          button.disabled = false;
        }
      });
    });

    list.querySelectorAll('.btn-reject').forEach((button) => {
      button.addEventListener('click', async () => {
        const card = button.closest('.payout-card');
        const id = card?.getAttribute('data-payout-id');
        if (!id) return;
        if (!confirm('Reject this withdrawal and return the funds to the user?')) return;
        button.disabled = true;
        try {
          await rejectPayout(id);
          showToast('Withdrawal rejected and funds returned.', 'success');
          fetchPayouts();
        } catch (error) {
          showToast(errorMessage(error, 'Failed to reject payout'), 'error');
          button.disabled = false;
        }
      });
    });
  } catch (error) {
    list.innerHTML = `<div class="payout-empty payout-error">${escapeHtml(errorMessage(error, 'Failed to load payouts.'))}</div>`;
  }
};

const init = async () => {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshDashboard();
  });
  window.addEventListener('focus', refreshDashboard);

  // Show the API address, so a wrong build setting is easy to see.
  const apiLabel = document.getElementById('login-api');
  if (apiLabel) apiLabel.textContent = `API: ${getApiBaseUrl()}`;

  window.addEventListener('admin-session-expired', () => {
    showLogin('Your admin session expired. Please log in again.');
  });

  document.getElementById('btn-login')?.addEventListener('click', () => {
    const password = document.getElementById('input-admin-secret').value;
    if (password) attemptLogin(password);
  });

  document.getElementById('input-admin-secret')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      const password = event.currentTarget.value;
      if (password) attemptLogin(password);
    }
  });

  const token = sessionStorage.getItem('ADMIN_TOKEN');
  if (token) {
    try {
      const stats = await getAdminStats();
      showDashboard();
      renderStats(stats);
      fetchHistory();
      fetchPayouts();
      if (!controlsBound) bindControls();
      startLive();
    } catch {
      adminLogout();
      showLogin();
    }
  }
};

const renderStats = (data) => {
  const container = document.getElementById('stats-container');
  if (!container) return;

  container.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 14px;">
      <h3 style="margin: 0;">Platform Statistics</h3>
      <span class="live-tag">● Live · ${new Date().toLocaleTimeString()}</span>
    </div>
    <div class="stat-grid">
      <div class="stat-card">
        <div class="stat-value">${data.totalUsers}</div>
        <div class="stat-label">Total Users</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${data.totalGames}</div>
        <div class="stat-label">Games Played</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${Number(data.totalRevenue || 0).toFixed(2)} ETB</div>
        <div class="stat-label">Total Deposits</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${data.pendingWithdrawals ?? 0}</div>
        <div class="stat-label">Pending Payouts</div>
      </div>
    </div>
  `;

  const settings = data.settings || {};
  const setValue = (id, value) => {
    const input = document.getElementById(id);
    if (!input || value === undefined || value === null) return;
    // Do not overwrite a field while the admin is typing in it.
    if (document.activeElement === input) return;
    input.value = value;
  };

  setValue('input-interval', settings.gameIntervalSec);
  setValue('input-draw-interval', settings.drawIntervalSec);
  setValue('input-max-cards', settings.maxCardsPerGame);
  setValue('input-card-price', settings.cardPrice);
  setValue('input-platform-fee', settings.platformFeePct);
  setValue('input-withdrawal-fee', settings.withdrawalFee);
  setValue('input-min-withdrawal', settings.minWithdrawal);
  setValue('input-min-games', settings.minGamesPlayed);
  setValue('input-welcome-bonus', settings.welcomeBonus);
  setValue('auto-broadcast-msg', settings.autoAdvertMessage);
  setValue('auto-broadcast-img', settings.autoAdvertImageUrl);
  setValue('auto-broadcast-vid', settings.autoAdvertVideoUrl);
  setValue('input-auto-time', settings.autoAdvertTime);
};

init();

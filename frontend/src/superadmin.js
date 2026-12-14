import { getApiBaseUrl } from './api.js';
import { showToast } from './utils.js';

const BASE = `${getApiBaseUrl()}/superadmin`;
const TOKEN_KEY = 'SUPERADMIN_TOKEN';

let refreshTimer = null;

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);

const request = async (path, options = {}) => {
  const token = sessionStorage.getItem(TOKEN_KEY);
  const response = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'x-superadmin-token': token } : {}),
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && path !== '/login') {
      sessionStorage.removeItem(TOKEN_KEY);
      showLogin('Session expired. Log in again.');
    }
    throw new Error(data.error || 'Request failed. Please try again.');
  }
  return data;
};

const showLogin = (message) => {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
  document.getElementById('app').style.display = 'none';
  document.getElementById('login-screen').style.display = 'flex';
  const input = document.getElementById('input-super-password');
  if (input) input.value = '';
  const error = document.getElementById('super-login-error');
  if (message) {
    error.innerText = message;
    error.style.display = 'block';
  } else {
    error.style.display = 'none';
  }
};

const showDashboard = () => {
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('app').style.display = 'block';
};

const setBadge = (id, text, tone) => {
  const badge = document.getElementById(id);
  if (!badge) return;
  badge.textContent = text;
  badge.className = `sa-badge${tone ? ` ${tone}` : ''}`;
};

const renderMode = (state) => {
  document.querySelectorAll('.sa-mode').forEach((card) => {
    const input = card.querySelector('input');
    const active = input?.value === state.mode;
    card.classList.toggle('active', active);
    if (input) input.checked = active;
  });

  setBadge('mode-live-badge', state.chapaLiveConfigured ? 'Live key is set' : 'Live key is missing', state.chapaLiveConfigured ? 'ok' : 'bad');
  setBadge(
    'mode-test-badge',
    state.chapaTestConfigured ? 'Test key is set' : 'Test key is missing',
    state.chapaTestConfigured ? 'ok' : 'bad'
  );
  setBadge(
    'mode-manual-badge',
    `${state.pendingVerifications || 0} waiting`,
    state.pendingVerifications > 0 ? 'ok' : ''
  );

  document.getElementById('input-manual-phone').value = state.manualPaymentPhone || '';
  document.getElementById('input-manual-name').value = state.manualPaymentName || '';
  document.getElementById('input-manual-note').value = state.manualPaymentNote || '';

  const warning = document.getElementById('mode-warning');
  if (state.mode === 'CHAPA_LIVE' && !state.chapaLiveConfigured) {
    warning.textContent = 'Chapa live is on, but CHAPA_SECRET_KEY is empty. Deposits will fail.';
    warning.style.display = 'block';
  } else if (state.mode === 'CHAPA_TEST' && !state.chapaTestConfigured) {
    warning.textContent = 'Chapa test is on, but no Chapa key is set. Deposits will fail.';
    warning.style.display = 'block';
  } else if (state.mode === 'MANUAL' && !state.manualPaymentPhone) {
    warning.textContent = 'Manual mode is on, but the Telebirr number is empty. Set it and save.';
    warning.style.display = 'block';
  } else {
    warning.style.display = 'none';
  }
};

const money = (value) => Number(value || 0).toFixed(2);

const renderVerifications = (deposits) => {
  const container = document.getElementById('verifications-list');
  if (!deposits.length) {
    container.innerHTML = '<div class="sa-empty">No manual deposits here.</div>';
    return;
  }

  container.innerHTML = deposits
    .map((deposit) => {
      const user = deposit.user || {};
      const who = user.username ? `@${user.username}` : [user.firstName, user.lastName].filter(Boolean).join(' ') || user.telegramId || 'Player';
      const when = deposit.createdAt ? new Date(deposit.createdAt).toLocaleString() : '';
      const receipt = deposit.proofUrl
        ? `<a href="${escapeHtml(deposit.proofUrl)}" target="_blank" rel="noopener noreferrer" style="color:#7ab8ff;">Open receipt link</a>`
        : '<span style="color:#666;">No receipt link</span>';
      const pending = deposit.status === 'PENDING';
      const actions = pending
        ? `<div class="sa-verify-actions">
             <button class="btn" data-action="approve" data-id="${escapeHtml(deposit.id)}">Approve and add money</button>
             <button class="btn" data-action="reject" data-id="${escapeHtml(deposit.id)}" style="background:#4a1d1d;">Reject</button>
           </div>`
        : '';

      return `
        <div class="sa-verify">
          <div class="sa-verify-head">
            <div>
              <div class="sa-verify-amount">${money(deposit.amount)} ETB</div>
              <div class="sa-verify-meta">${escapeHtml(who)} · payer ${escapeHtml(deposit.user?.phoneNumber || '-')}</div>
            </div>
            <div style="text-align:right;">
              <div style="color:#cccccc; font-size:0.85rem;">${escapeHtml(deposit.status)}</div>
              <div class="sa-verify-meta">${escapeHtml(when)}</div>
            </div>
          </div>
          <div class="sa-verify-meta">Transaction: ${escapeHtml(deposit.proofRef || '-')} · ${receipt}</div>
          ${actions}
        </div>
      `;
    })
    .join('');
};

const loadVerifications = async () => {
  const status = document.getElementById('verify-status').value;
  const deposits = await request(`/verifications?status=${encodeURIComponent(status)}`);
  renderVerifications(deposits);
};

const loadState = async () => {
  const state = await request('/payment-settings');
  renderMode(state);
  return state;
};

const refreshAll = async () => {
  try {
    await loadState();
    await loadVerifications();
  } catch {
    // Keep the last view. A 401 already returns to the login screen.
  }
};

const saveMode = async () => {
  const button = document.getElementById('btn-save-mode');
  const mode = document.querySelector('input[name="payment-mode"]:checked')?.value;
  if (!mode) return showToast('Choose one payment mode.', 'error');

  button.disabled = true;
  button.innerText = 'Saving...';
  try {
    const state = await request('/payment-mode', {
      method: 'POST',
      body: JSON.stringify({
        mode,
        manualPaymentPhone: document.getElementById('input-manual-phone').value,
        manualPaymentName: document.getElementById('input-manual-name').value,
        manualPaymentNote: document.getElementById('input-manual-note').value
      })
    });
    renderMode(state);
    showToast('Payment mode saved. All new deposits use this mode now.', 'success');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    button.disabled = false;
    button.innerText = 'Save payment mode';
  }
};

const act = async (action, id) => {
  if (action === 'reject') {
    const reason = window.prompt('Reason for rejecting this deposit? (optional)') ?? null;
    if (reason === null) return;
    try {
      const result = await request(`/verifications/${encodeURIComponent(id)}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason })
      });
      showToast(result.message, 'success');
    } catch (error) {
      showToast(error.message, 'error');
    }
    refreshAll();
    return;
  }

  if (!window.confirm('Add this money to the player wallet?')) return;
  try {
    const result = await request(`/verifications/${encodeURIComponent(id)}/approve`, { method: 'POST' });
    showToast(result.message, 'success');
  } catch (error) {
    showToast(error.message, 'error');
  }
  refreshAll();
};

const attemptLogin = async () => {
  const password = document.getElementById('input-super-password').value;
  const error = document.getElementById('super-login-error');
  error.style.display = 'none';
  try {
    const data = await request('/login', { method: 'POST', body: JSON.stringify({ password }) });
    sessionStorage.setItem(TOKEN_KEY, data.token);
    showDashboard();
    await refreshAll();
    if (!refreshTimer) {
      refreshTimer = setInterval(() => {
        if (!document.hidden) loadVerifications().catch(() => undefined);
      }, 20000);
    }
  } catch (loginError) {
    sessionStorage.removeItem(TOKEN_KEY);
    showLogin(loginError.message);
  }
};

const bind = () => {
  document.getElementById('btn-super-login')?.addEventListener('click', attemptLogin);
  document.getElementById('input-super-password')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') attemptLogin();
  });
  document.getElementById('btn-super-logout')?.addEventListener('click', () => {
    sessionStorage.removeItem(TOKEN_KEY);
    showLogin();
  });
  document.getElementById('btn-save-mode')?.addEventListener('click', saveMode);
  document.getElementById('btn-refresh-verifications')?.addEventListener('click', refreshAll);
  document.getElementById('verify-status')?.addEventListener('change', () => {
    loadVerifications().catch((error) => showToast(error.message, 'error'));
  });

  document.getElementById('mode-grid')?.addEventListener('click', (event) => {
    const card = event.target.closest('.sa-mode');
    if (!card) return;
    document.querySelectorAll('.sa-mode').forEach((item) => item.classList.toggle('active', item === card));
    const input = card.querySelector('input');
    if (input) input.checked = true;
  });

  document.getElementById('verifications-list')?.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    act(button.dataset.action, button.dataset.id);
  });
};

const start = async () => {
  bind();
  if (!sessionStorage.getItem(TOKEN_KEY)) return;
  try {
    showDashboard();
    await refreshAll();
    if (!refreshTimer) {
      refreshTimer = setInterval(() => {
        if (!document.hidden) loadVerifications().catch(() => undefined);
      }, 20000);
    }
  } catch {
    showLogin();
  }
};

start();

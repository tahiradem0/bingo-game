import { getApiBaseUrl } from './api.js';
import { showToast } from './utils.js';

const BASE = `${getApiBaseUrl()}/superadmin`;
const TOKEN_KEY = 'SUPERADMIN_TOKEN';

let refreshTimer = null;
let accounts = [];
let methods = [];
let stateLoaded = false;
let bingoSettingsLoaded = false;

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
  document.querySelectorAll('#mode-grid .sa-mode').forEach((card) => {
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

  accounts = Array.isArray(state.paymentAccounts) ? state.paymentAccounts.map((item) => ({ ...item })) : [];
  methods = Array.isArray(state.methods) ? state.methods : [];
  renderMethods();
  document.getElementById('input-manual-note').value = state.manualPaymentNote || '';

  const enabledCount = accounts.filter((account) => account.enabled).length;
  const warning = document.getElementById('mode-warning');
  if (state.degraded) {
    warning.textContent =
      'Some payment settings could not be read. The server may be running an old build or the database schema is behind. Redeploy the latest version.';
    warning.style.display = 'block';
  } else if (state.mode === 'CHAPA_LIVE' && !state.chapaLiveConfigured) {
    warning.textContent = 'Chapa live is on, but CHAPA_SECRET_KEY is empty. Deposits will fail.';
    warning.style.display = 'block';
  } else if (state.mode === 'CHAPA_TEST' && !state.chapaTestConfigured) {
    warning.textContent = 'Chapa test is on, but no Chapa key is set. Deposits will fail.';
    warning.style.display = 'block';
  } else if (state.mode === 'MANUAL' && enabledCount === 0) {
    warning.textContent = 'Manual mode is on, but every payment method is switched off. Turn one on and save.';
    warning.style.display = 'block';
  } else {
    warning.style.display = 'none';
  }

  stateLoaded = true;
};

const renderBingoSettings = (state) => {
  const mode = state.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO';
  document.querySelectorAll('.sa-bingo-mode').forEach((card) => {
    const input = card.querySelector('input');
    const active = input?.value === mode;
    card.classList.toggle('active', active);
    if (input) input.checked = active;
  });

  const current = document.getElementById('bingo-mode-current');
  if (!current) return;
  const next = state.nextGameMode
    ? `Next round: ${state.nextGameMode === 'MANUAL' ? 'Player claims Bingo' : 'Automatic Bingo'}.`
    : 'No round is waiting to start. The next round will use the saved mode.';
  const active = state.activeGameMode
    ? ` Active round: ${state.activeGameMode === 'MANUAL' ? 'Player claims Bingo' : 'Automatic Bingo'}; it will not be changed.`
    : '';
  current.textContent = `${next}${active}`;
  bingoSettingsLoaded = true;
};

const renderMethods = () => {
  const list = document.getElementById('methods-list');
  if (!list) return;
  if (!methods.length) {
    list.innerHTML = '<div class="sa-empty">No payment methods are available. Refresh the page.</div>';
    return;
  }

  list.innerHTML = methods
    .map((method) => {
      const own = accounts
        .map((account, index) => ({ ...account, index }))
        .filter((account) => account.method === method.value);
      const on = own.some((account) => account.enabled);
      const subtitle = !on
        ? 'Hidden from players'
        : own.some((account) => String(account.number || '').replace(/\D/g, '').length >= 6)
          ? 'Shown to players'
          : 'On — add a number below';

      const rows = own.length
        ? own
            .map(
              (account) => `
                <div class="sa-account" data-index="${account.index}">
                  <input type="text" data-field="number" value="${escapeHtml(account.number)}" placeholder="${escapeHtml(
                    method.hint
                  )}" inputmode="numeric" autocomplete="off" ${on ? '' : 'disabled'}>
                  <input type="text" data-field="name" value="${escapeHtml(
                    account.name || ''
                  )}" placeholder="Account holder name" autocomplete="off" ${on ? '' : 'disabled'}>
                  <button type="button" class="sa-account-remove" data-remove="${account.index}" title="Remove this number">✕</button>
                </div>
              `
            )
            .join('')
        : '<p class="sa-method-empty">No number saved yet.</p>';

      return `
        <div class="sa-method ${on ? 'is-on' : 'is-off'}" data-method="${escapeHtml(method.value)}">
          <div class="sa-method-head">
            <span class="sa-method-logo">
              <b>${escapeHtml(method.short || method.label)}</b>
              <img src="${escapeHtml(method.logo || '')}" alt="" loading="lazy">
            </span>
            <div class="sa-method-name">
              <strong>${escapeHtml(method.label)}</strong>
              <small>${escapeHtml(subtitle)}</small>
            </div>
            <label class="sa-switch">
              <input type="checkbox" data-method-toggle="${escapeHtml(method.value)}" ${
                on ? 'checked' : ''
              } aria-label="Show ${escapeHtml(method.label)} to players">
              <span class="sa-switch-track"><span class="sa-switch-thumb"></span></span>
            </label>
          </div>
          <div class="sa-method-body">
            ${rows}
            <button type="button" class="sa-add-account" data-add-account="${escapeHtml(method.value)}" ${
              on ? '' : 'disabled'
            }>+ Add another number</button>
          </div>
        </div>
      `;
    })
    .join('');
};

const showFormError = (message) => {
  const box = document.getElementById('mode-error');
  if (!box) return;
  box.textContent = message;
  box.style.display = 'block';
};

const clearFormError = () => {
  const box = document.getElementById('mode-error');
  if (!box) return;
  box.textContent = '';
  box.style.display = 'none';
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
      const autoCheck = deposit.metadata?.autoCheck
        ? `<div class="sa-verify-meta">Auto check: ${escapeHtml(deposit.metadata.autoCheck)}${
            deposit.metadata.autoReason ? ` — ${escapeHtml(deposit.metadata.autoReason)}` : ''
          }${deposit.metadata.payMethod ? ` · ${escapeHtml(deposit.metadata.payMethod)}` : ''}</div>`
        : '';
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
          ${autoCheck}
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
    await loadBingoSettings();
    await loadVerifications();
  } catch {
    // Keep the last view. A 401 already returns to the login screen.
  }
};

const loadBingoSettings = async () => {
  renderBingoSettings(await request('/bingo-settings'));
};

const saveBingoMode = async () => {
  const button = document.getElementById('btn-save-bingo-mode');
  const mode = document.querySelector('input[name="bingo-mode"]:checked')?.value;
  const error = document.getElementById('bingo-mode-error');
  if (error) {
    error.textContent = '';
    error.style.display = 'none';
  }
  if (!bingoSettingsLoaded) {
    if (error) {
      error.textContent = 'Bingo settings are still loading. Wait a moment and try again.';
      error.style.display = 'block';
    }
    return;
  }
  if (mode !== 'AUTO' && mode !== 'MANUAL') {
    if (error) {
      error.textContent = 'Choose a Bingo mode.';
      error.style.display = 'block';
    }
    return;
  }

  button.disabled = true;
  button.innerText = 'Saving...';
  try {
    const state = await request('/bingo-settings', {
      method: 'POST',
      body: JSON.stringify({ bingoMode: mode })
    });
    renderBingoSettings(state);
    showToast('Bingo mode saved. Active rounds are unchanged.', 'success');
  } catch (saveError) {
    if (error) {
      error.textContent = saveError.message;
      error.style.display = 'block';
    }
  } finally {
    button.disabled = false;
    button.innerText = 'Save Bingo mode';
  }
};

const saveMode = async () => {
  const button = document.getElementById('btn-save-mode');
  const mode = document.querySelector('input[name="payment-mode"]:checked')?.value;
  clearFormError();
  if (!mode) return showFormError('Choose one payment mode.');
  if (!stateLoaded) {
    return showFormError('Payment settings are still loading. Wait a moment and try again.');
  }

  // Only rows with a real number are saved. The server applies the same rule.
  const payable = accounts
    .map((account) => ({
      id: account.id,
      method: account.method,
      number: String(account.number || '').replace(/[^0-9]/g, ''),
      name: account.name || '',
      enabled: account.enabled !== false
    }))
    .filter((account) => account.number.length >= 6);

  if (mode === 'MANUAL') {
    for (const method of methods) {
      const switchedOn = accounts.some(
        (account) => account.method === method.value && account.enabled !== false
      );
      if (!switchedOn) continue;
      if (!payable.some((account) => account.method === method.value && account.enabled)) {
        return showFormError(
          `${method.label} is switched on but has no account number. Add the number or switch it off.`
        );
      }
    }
    if (!payable.some((account) => account.enabled)) {
      return showFormError(
        'Turn on at least one payment method (Telebirr, CBE, or BOA) and add its number.'
      );
    }
  }

  button.disabled = true;
  button.innerText = 'Saving...';
  try {
    const state = await request('/payment-mode', {
      method: 'POST',
      body: JSON.stringify({
        mode,
        manualPaymentAccounts: payable,
        manualPaymentNote: document.getElementById('input-manual-note').value
      })
    });
    renderMode(state);
    clearFormError();
    showToast('Payment mode saved. All new deposits use this mode now.', 'success');
  } catch (error) {
    showFormError(error.message);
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
  document.getElementById('btn-save-bingo-mode')?.addEventListener('click', saveBingoMode);
  document.getElementById('btn-refresh-verifications')?.addEventListener('click', refreshAll);
  document.getElementById('verify-status')?.addEventListener('change', () => {
    loadVerifications().catch((error) => showToast(error.message, 'error'));
  });

  const methodsList = document.getElementById('methods-list');

  const readAccountField = (event) => {
    const input = event.target.closest('[data-field]');
    if (!input) return;
    const row = input.closest('.sa-account');
    if (!row) return;
    const index = Number(row.dataset.index);
    const account = accounts[index];
    if (!account) return;
    const field = input.dataset.field;
    if (field === 'number') {
      account.number = input.value.replace(/[^0-9]/g, '');
      if (input.value !== account.number) input.value = account.number;
    } else if (field === 'name') {
      account.name = input.value;
    }
    clearFormError();
  };

  const toggleMethod = (toggle) => {
    const method = toggle.dataset.methodToggle;
    const on = toggle.checked;
    const own = accounts.filter((account) => account.method === method);
    if (on && own.length === 0) {
      accounts.push({ id: '', method, number: '', name: '', enabled: true });
    } else {
      own.forEach((account) => {
        account.enabled = on;
      });
    }
    clearFormError();
    renderMethods();
  };

  methodsList?.addEventListener('change', (event) => {
    const toggle = event.target.closest('[data-method-toggle]');
    if (toggle) return toggleMethod(toggle);
    readAccountField(event);
  });
  methodsList?.addEventListener('input', (event) => {
    if (event.target.closest('[data-field]')) readAccountField(event);
  });
  methodsList?.addEventListener('click', (event) => {
    const add = event.target.closest('[data-add-account]');
    if (add) {
      accounts.push({
        id: '',
        method: add.dataset.addAccount,
        number: '',
        name: '',
        enabled: true
      });
      clearFormError();
      renderMethods();
      return;
    }

    const remove = event.target.closest('[data-remove]');
    if (remove) {
      accounts.splice(Number(remove.dataset.remove), 1);
      clearFormError();
      renderMethods();
    }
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

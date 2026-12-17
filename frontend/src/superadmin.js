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
  const ageInput = document.getElementById('input-receipt-age');
  if (ageInput) ageInput.value = state.manualReceiptMaxAgeMinutes ?? 1440;
  const idsInput = document.getElementById('input-admin-telegram-ids');
  if (idsInput && document.activeElement !== idsInput) idsInput.value = state.adminTelegramIds || '';
  const proxyInput = document.getElementById('input-telebirr-proxy');
  if (proxyInput && document.activeElement !== proxyInput) proxyInput.value = state.telebirrProxyUrl || '';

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

const loadState = async () => {
  const state = await request('/payment-settings');
  renderMode(state);
  return state;
};

const refreshAll = async () => {
  try {
    await loadState();
    await loadBingoSettings();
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

const saveReceiptPolicy = async () => {
  const button = document.getElementById('btn-save-policy');
  const input = document.getElementById('input-receipt-age');
  const raw = String(input?.value ?? '').trim();
  const minutes = Number(raw);
  if (raw === '' || !Number.isFinite(minutes) || minutes < 0 || minutes > 43200) {
    showToast('Enter a receipt age between 0 and 43200 minutes.', 'error');
    return;
  }
  button.disabled = true;
  button.innerText = 'Saving...';
  try {
    const state = await request('/receipt-policy', {
      method: 'POST',
      body: JSON.stringify({ manualReceiptMaxAgeMinutes: Math.floor(minutes) })
    });
    renderMode(state);
    showToast(
      state.manualReceiptMaxAgeMinutes > 0
        ? `Receipts older than ${state.manualReceiptMaxAgeMinutes} minutes will be rejected.`
        : 'Receipt age limit turned off.',
      'success'
    );
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    button.disabled = false;
    button.innerText = 'Save receipt age';
  }
};

const saveTelegramSettings = async () => {
  const button = document.getElementById('btn-save-telegram');
  const error = document.getElementById('telegram-error');
  if (error) {
    error.textContent = '';
    error.style.display = 'none';
  }
  const adminTelegramIds = document.getElementById('input-admin-telegram-ids')?.value || '';
  const telebirrProxyUrl = document.getElementById('input-telebirr-proxy')?.value || '';
  button.disabled = true;
  button.innerText = 'Saving...';
  try {
    const state = await request('/telegram-settings', {
      method: 'POST',
      body: JSON.stringify({ adminTelegramIds, telebirrProxyUrl })
    });
    renderMode(state);
    showToast('Telegram settings saved.', 'success');
  } catch (saveError) {
    if (error) {
      error.textContent = saveError.message;
      error.style.display = 'block';
    }
  } finally {
    button.disabled = false;
    button.innerText = 'Save Telegram settings';
  }
};

const testTelebirrProxy = async () => {
  const button = document.getElementById('btn-test-proxy');
  const result = document.getElementById('proxy-test-result');
  const telebirrProxyUrl = document.getElementById('input-telebirr-proxy')?.value || '';
  if (result) {
    result.textContent = '';
    result.style.display = 'none';
  }
  button.disabled = true;
  button.innerText = 'Testing...';
  try {
    const data = await request('/test-telebirr-proxy', {
      method: 'POST',
      body: JSON.stringify({ telebirrProxyUrl })
    });
    const message = data.message || (data.ok ? 'Proxy works.' : 'Proxy failed.');
    if (result) {
      result.textContent = message;
      result.style.color = data.ok ? '#4cd964' : '#ff6b6b';
      result.style.display = 'block';
    }
    showToast(message, data.ok ? 'success' : 'error');
  } catch (error) {
    if (result) {
      result.textContent = error.message;
      result.style.color = '#ff6b6b';
      result.style.display = 'block';
    }
    showToast(error.message, 'error');
  } finally {
    button.disabled = false;
    button.innerText = 'Test Telebirr proxy';
  }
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
  document.getElementById('btn-save-policy')?.addEventListener('click', saveReceiptPolicy);
  document.getElementById('btn-save-telegram')?.addEventListener('click', saveTelegramSettings);
  document.getElementById('btn-test-proxy')?.addEventListener('click', testTelebirrProxy);
  document.getElementById('btn-save-bingo-mode')?.addEventListener('click', saveBingoMode);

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
};

const start = async () => {
  bind();
  if (!sessionStorage.getItem(TOKEN_KEY)) return;
  try {
    showDashboard();
    await refreshAll();
  } catch {
    showLogin();
  }
};

start();

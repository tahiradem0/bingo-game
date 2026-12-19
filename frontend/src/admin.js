import api, {
  adminLogin,
  adminLogout,
  getAdminStats,
  getAdminReferrals,
  getAdminPayouts,
  approvePayout,
  rejectPayout,
  getAdminVerifications,
  approveVerification,
  rejectVerification,
  recheckVerification,
  errorMessage,
  getApiBaseUrl
} from './api.js';
import { showToast } from './utils.js';

let controlsBound = false;
let liveTimer = null;
let refreshing = false;
let roomDraft = null;
let roomsInitialized = false;

const DEFAULT_ROOMS = [
  { id: 'room-10', name: '10 Br Room', price: 10 },
  { id: 'room-20', name: '20 Br Room', price: 20 },
  { id: 'room-30', name: '30 Br Room', price: 30 }
];

const drawRoomsEditor = () => {
  const editor = document.getElementById('rooms-editor');
  if (!editor || !Array.isArray(roomDraft)) return;
  if (roomDraft.length === 0) {
    editor.innerHTML = '<div class="admin-hint">No rooms yet. Press Add room.</div>';
    return;
  }
  editor.innerHTML = roomDraft
    .map(
      (room, index) => `
      <div class="room-edit-row" data-index="${index}">
        <span class="room-edit-index">#${index + 1}</span>
        <input type="text" data-room-field="name" data-index="${index}" value="${escapeHtml(room.name || '')}" placeholder="Room name (e.g. 10 Br Room)" maxlength="32" />
        <input type="number" data-room-field="price" data-index="${index}" value="${Number(room.price) || ''}" min="1" step="1" placeholder="Card price (ETB)" />
        <button type="button" class="btn btn-small btn-room-remove" data-index="${index}">Remove</button>
      </div>`
    )
    .join('');
};

const initRoomsEditor = (rooms) => {
  if (roomsInitialized) return;
  roomDraft = Array.isArray(rooms) && rooms.length ? rooms.map((room) => ({ ...room })) : DEFAULT_ROOMS.map((room) => ({ ...room }));
  roomsInitialized = true;
  drawRoomsEditor();
};

const saveRooms = async (button) => {
  if (!Array.isArray(roomDraft) || roomDraft.length === 0) {
    return showToast('Add at least one room.', 'error');
  }
  const rooms = roomDraft.map((room, index) => ({
    id: room.id || `room-${index + 1}-${Date.now().toString(36)}`,
    name: String(room.name || '').trim() || `${Number(room.price)} Br Room`,
    price: Number(room.price)
  }));
  if (rooms.some((room) => !Number.isFinite(room.price) || room.price <= 0)) {
    return showToast('Each room needs a card price greater than 0.', 'error');
  }
  const oldLabel = button?.innerText;
  if (button) {
    button.disabled = true;
    button.innerText = 'Saving...';
  }
  try {
    const response = await api.post('/admin/settings', { rooms });
    roomDraft = Array.isArray(response.data?.rooms)
      ? response.data.rooms.map((room) => ({ ...room }))
      : rooms;
    drawRoomsEditor();
    showToast('Rooms saved.', 'success');
  } catch (error) {
    showToast(errorMessage(error, 'Failed to save rooms'), 'error');
  } finally {
    if (button) {
      button.disabled = false;
      button.innerText = oldLabel || 'Save Rooms';
    }
  }
};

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
    await Promise.allSettled([fetchHistory(), fetchPayouts(), fetchReferrals(), fetchVerifications()]);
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
    fetchReferrals();
    fetchVerifications();
    if (!controlsBound) bindControls();
    startLive();
  } catch (loginError) {
    adminLogout();
    showLogin(errorMessage(loginError, 'Invalid admin password.'));
  }
};

// Show the money rule in one line, so the admin sees the result before saving.
const updateFeePreview = () => {
  const box = document.getElementById('fee-preview');
  if (!box) return;
  const price = Number(document.getElementById('input-card-price')?.value || 0);
  const mode = document.getElementById('input-platform-fee-mode')?.value || 'FLAT';
  const flat = Number(document.getElementById('input-platform-fee-flat')?.value || 0);
  const pct = Number(document.getElementById('input-platform-fee')?.value || 0);
  const rawFee = mode === 'FLAT' ? flat : (price * pct) / 100;
  const fee = Math.min(price, Math.max(0, Math.round(rawFee * 100) / 100));
  const pot = Math.round((price - fee) * 100) / 100;
  box.textContent =
    `Player pays ${price.toFixed(2)} ETB for a card. ` +
    `House keeps ${fee.toFixed(2)} ETB. ` +
    `${pot.toFixed(2)} ETB goes to the prize pool. ` +
    `Two cards make a ${(pot * 2).toFixed(2)} ETB prize.`;
};

const collectSettings = () => {
  const get = (id) => document.getElementById(id)?.value;
  const checked = (id) => Boolean(document.getElementById(id)?.checked);

  return {
    gameIntervalSec: get('input-interval'),
    drawIntervalSec: get('input-draw-interval'),
    maxCardsPerGame: get('input-max-cards'),
    minPlayersToStart: get('input-min-players'),
    cardPrice: get('input-card-price'),
    platformFeeMode: get('input-platform-fee-mode'),
    platformFeePct: get('input-platform-fee'),
    platformFeeFlat: get('input-platform-fee-flat'),
    withdrawalFee: get('input-withdrawal-fee'),
    withdrawalFeeMode: get('input-withdrawal-fee-mode'),
    withdrawalFeePct: get('input-withdrawal-fee-pct'),
    withdrawalFeeMin: get('input-withdrawal-fee-min'),
    withdrawalFeeMax: get('input-withdrawal-fee-max'),
    minWithdrawal: get('input-min-withdrawal'),
    minGamesPlayed: get('input-min-games'),
    welcomeBonus: get('input-welcome-bonus'),
    depositMin: get('input-deposit-min'),
    depositMax: get('input-deposit-max'),
    depositDailyLimit: get('input-deposit-daily'),
    wagerMultiplier: get('input-wager-multiplier'),
    bonusWinCap: get('input-bonus-cap'),
    bonusWinCapEnabled: checked('input-bonus-cap-enabled') ? 'true' : 'false',
    referralBonus: get('input-referral-bonus'),
    referralMinDeposit: get('input-referral-min-deposit'),
    referralCommissionPct: get('input-referral-commission'),
    referralMaxPerUser: get('input-referral-max'),
    streakRewards: get('input-streak-rewards'),
    streakEnabled: checked('input-streak-enabled') ? 'true' : 'false',
    tickerEnabled: checked('input-ticker-enabled') ? 'true' : 'false',
    liveCountEnabled: checked('input-live-enabled') ? 'true' : 'false',
    contactAgentUsername: get('input-contact-agent') || ''
  };
};

const saveSettings = async (button) => {
  const payload = collectSettings();
  const autoMessage = document.getElementById('auto-broadcast-msg').value;
  const autoImage = document.getElementById('auto-broadcast-img').value;
  const autoVideo = document.getElementById('auto-broadcast-vid').value;
  const autoTime = document.getElementById('input-auto-time').value;
  const autoFile = document.getElementById('auto-broadcast-file').files[0];

  const oldLabel = button?.innerText;
  if (button) {
    button.disabled = true;
    button.innerText = 'Saving...';
  }

  try {
    let response;
    if (autoFile) {
      const form = new FormData();
      for (const [key, value] of Object.entries(payload)) {
        if (value !== undefined && value !== '') form.append(key, value);
      }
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
  } finally {
    if (button) {
      button.disabled = false;
      button.innerText = oldLabel || 'Save Settings';
    }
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
    const buttonText = document.getElementById('broadcast-button')?.value || '';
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
        if (buttonText) payload.append('buttonText', buttonText);
        payload.append('file', file);
        headers = { 'Content-Type': 'multipart/form-data' };
      } else {
        payload = { message, imageUrl, videoUrl, buttonText };
      }

      const response = await api.post('/admin/broadcast', payload, { headers });
      showToast(response.data.message, 'success');
      document.getElementById('broadcast-msg').value = '';
      document.getElementById('broadcast-img').value = '';
      document.getElementById('broadcast-vid').value = '';
      if (buttonText && !response.data.button) {
        showToast('No game link is set (MINI_APP_URL), so the message has no button.', 'error');
      }
    } catch (error) {
      showToast(errorMessage(error, 'Failed to broadcast'), 'error');
    } finally {
      button.disabled = false;
      button.innerText = '🚀 Send Broadcast Now';
    }
  });

  document.getElementById('btn-save-settings')?.addEventListener('click', (event) =>
    saveSettings(event.currentTarget)
  );

  document.getElementById('btn-save-rooms')?.addEventListener('click', (event) => saveRooms(event.currentTarget));
  document.getElementById('btn-add-room')?.addEventListener('click', () => {
    if (!Array.isArray(roomDraft)) roomDraft = DEFAULT_ROOMS.map((room) => ({ ...room }));
    if (roomDraft.length >= 12) return showToast('You can have up to 12 rooms.', 'error');
    const nextPrice = (roomDraft.length + 1) * 10;
    roomDraft.push({ id: `room-${Date.now().toString(36)}`, name: `${nextPrice} Br Room`, price: nextPrice });
    drawRoomsEditor();
  });
  document.getElementById('rooms-editor')?.addEventListener('input', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.dataset.roomField) return;
    const index = Number(input.dataset.index);
    if (!roomDraft || !roomDraft[index]) return;
    roomDraft[index][input.dataset.roomField] = input.dataset.roomField === 'price' ? Number(input.value) : input.value;
  });
  document.getElementById('rooms-editor')?.addEventListener('click', (event) => {
    const button = event.target.closest('.btn-room-remove');
    if (!button || !Array.isArray(roomDraft)) return;
    const index = Number(button.dataset.index);
    roomDraft.splice(index, 1);
    drawRoomsEditor();
  });
  document.getElementById('btn-save-fee')?.addEventListener('click', (event) =>
    saveSettings(event.currentTarget)
  );

  for (const id of [
    'input-card-price',
    'input-platform-fee-mode',
    'input-platform-fee-flat',
    'input-platform-fee'
  ]) {
    document.getElementById(id)?.addEventListener('input', updateFeePreview);
    document.getElementById(id)?.addEventListener('change', updateFeePreview);
  }
  document.getElementById('btn-save-economy')?.addEventListener('click', (event) =>
    saveSettings(event.currentTarget)
  );
  document.getElementById('btn-save-contact')?.addEventListener('click', (event) =>
    saveSettings(event.currentTarget)
  );

  document.getElementById('btn-refresh-payouts')?.addEventListener('click', fetchPayouts);
  document.getElementById('btn-refresh-referrals')?.addEventListener('click', fetchReferrals);
  document.getElementById('btn-refresh-verifications')?.addEventListener('click', () => {
    fetchVerifications().catch((error) => showToast(errorMessage(error, 'Failed to load deposits'), 'error'));
  });
  document.getElementById('verify-status')?.addEventListener('change', () => {
    fetchVerifications().catch((error) => showToast(errorMessage(error, 'Failed to load deposits'), 'error'));
  });
  document.getElementById('verifications-list')?.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const card = button.closest('.verify-card');
    const id = card?.getAttribute('data-id');
    if (!id) return;
    handleVerificationAction(button.dataset.action, id, card?.getAttribute('data-autocheck') || '');
  });
};

const verificationStatusLabel = (status) => {
  if (status === 'PENDING') return 'Needs review';
  if (status === 'COMPLETED') return 'Approved';
  if (status === 'FAILED') return 'Rejected';
  return status || '-';
};

const renderVerifications = (deposits) => {
  const container = document.getElementById('verifications-list');
  if (!container) return;

  if (!Array.isArray(deposits) || deposits.length === 0) {
    container.innerHTML = '<div class="payout-empty">No manual deposits here.</div>';
    return;
  }

  container.innerHTML = deposits
    .map((deposit) => {
      const user = deposit.user || {};
      const who =
        user.username
          ? `@${user.username}`
          : [user.firstName, user.lastName].filter(Boolean).join(' ') ||
            user.telegramId ||
            'Player';
      const metadata = deposit.metadata || {};
      const parsed = metadata.parsedReceipt || null;
      const when = deposit.createdAt ? new Date(deposit.createdAt).toLocaleString() : '';
      const receiptLink = deposit.proofUrl
        ? `<a href="${escapeHtml(deposit.proofUrl)}" target="_blank" rel="noopener noreferrer" style="color:#7ab8ff;">Open receipt link</a>`
        : '<span style="color:#666;">No receipt link</span>';
      const proofLink = deposit.proofImageName
        ? `<button type="button" class="verify-link" data-action="proof">Open screenshot</button>`
        : '';
      const autoCheck = metadata.autoCheck
        ? `<div class="verify-meta"><span>Automatic check: <b>${escapeHtml(metadata.autoCheck)}${
            metadata.receiptSource === 'screenshot'
              ? ' (from screenshot)'
              : metadata.receiptSource === 'qr'
                ? ' (from receipt QR code)'
                : ''
          }</b></span>${
            metadata.autoReason ? `<span>${escapeHtml(metadata.autoReason)}</span>` : ''
          }</div>`
        : '';
      const parsedLine = parsed
        ? `<div class="verify-meta">
             <span>Receipt amount: <b>${parsed.amount != null ? `${Number(parsed.amount).toFixed(2)} ETB` : '-'}</b></span>
             <span>Name: <b>${escapeHtml(parsed.name || '-')}</b></span>
             <span>Account: <b>${escapeHtml(parsed.account || '-')}</b></span>
             <span>Payer: <b>${escapeHtml(parsed.payerName || '-')}</b></span>
             <span>Status: <b>${escapeHtml(parsed.status || '-')}</b></span>
             <span>Date: <b>${escapeHtml(parsed.date ? new Date(parsed.date).toLocaleString() : '-')}</b></span>
             <span>Reference: <b>${escapeHtml(parsed.reference || '-')}</b></span>
           </div>`
        : '';
      const ocrLine = metadata.ocrText
        ? `<div class="verify-reason">Read from screenshot:
             <pre class="verify-ocr">${escapeHtml(String(metadata.ocrText).slice(0, 600))}</pre>
           </div>`
        : '';
      const reasonBox =
        deposit.status === 'PENDING' && metadata.autoReason
          ? `<div class="verify-reason">Why it is waiting: ${escapeHtml(metadata.autoReason)}</div>`
          : deposit.status === 'FAILED' && metadata.rejectReason
            ? `<div class="verify-reason bad">Rejected: ${escapeHtml(metadata.rejectReason)}</div>`
            : metadata.override
              ? `<div class="verify-reason">Approved anyway by admin${
                  metadata.overrideReason ? `: ${escapeHtml(metadata.overrideReason)}` : ''
                }</div>`
              : '';
      const pending = deposit.status === 'PENDING';
      const notVerified = metadata.autoCheck !== 'VERIFIED';
      const actions = pending
        ? `<div class="verify-actions">
             <button class="btn btn-recheck" data-action="recheck">Re-check receipt</button>
             <button class="btn ${notVerified ? 'btn-override' : 'btn-approve'}" data-action="approve">${
               notVerified ? 'Approve anyway' : 'Approve and add money'
             }</button>
             <button class="btn btn-reject" data-action="reject">Reject</button>
           </div>`
        : '';

      return `
        <div class="verify-card" data-id="${escapeHtml(deposit.id)}" data-autocheck="${escapeHtml(metadata.autoCheck || '')}">
          <div class="verify-top">
            <div>
              <div class="verify-amount">${Number(deposit.amount || 0).toFixed(2)} ETB</div>
              <div class="verify-meta">
                <span><b>${escapeHtml(who)}</b></span>
                <span>Payer number: <b>${escapeHtml(metadata.payerPhone || user.phoneNumber || '-')}</b></span>
                <span>Paid to: <b>${escapeHtml(metadata.payMethod || '-')} ${escapeHtml(metadata.accountNumber || '')}</b></span>
              </div>
            </div>
            <span class="verify-status ${escapeHtml(deposit.status || '')}">${escapeHtml(verificationStatusLabel(deposit.status))}</span>
          </div>
          <div class="verify-meta">
            <span>Transaction: <b>${escapeHtml(deposit.proofRef || metadata.originalProofRef || '-')}</b></span>
            <span>Submitted: <b>${escapeHtml(when)}</b></span>
            <span>${receiptLink}${proofLink ? ` · ${proofLink}` : ''}</span>
          </div>
          ${autoCheck}
          ${parsedLine}
          ${ocrLine}
          ${reasonBox}
          ${actions}
        </div>
      `;
    })
    .join('');
};

const fetchVerifications = async () => {
  const container = document.getElementById('verifications-list');
  if (!container) return;
  const status = document.getElementById('verify-status')?.value || 'PENDING';
  const deposits = await getAdminVerifications(status);
  renderVerifications(deposits);
};

const handleVerificationAction = async (action, id, autoCheck) => {
  if (action === 'proof') {
    try {
      const response = await api.get(`/admin/verifications/${encodeURIComponent(id)}/proof`, {
        responseType: 'blob'
      });
      const url = URL.createObjectURL(response.data);
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) {
      showToast(errorMessage(error, 'Could not open the screenshot.'), 'error');
    }
    return;
  }
  try {
    if (action === 'recheck') {
      const button = document.querySelector(`.verify-card[data-id="${CSS.escape(id)}"] .btn-recheck`);
      if (button) {
        button.disabled = true;
        button.innerText = 'Checking...';
      }
      const result = await recheckVerification(id);
      showToast(result.message || 'Receipt re-checked.', result.outcome === 'FAILED' ? 'error' : 'success');
    } else if (action === 'approve') {
      let payload = {};
      if (autoCheck !== 'VERIFIED') {
        const reason = window.prompt(
          'This receipt did not pass the automatic check. Type why you are approving it anyway:'
        );
        if (reason === null) return;
        if (reason.trim().length < 3) {
          showToast('Please write a short reason for approving anyway.', 'error');
          return;
        }
        payload = { override: true, reason: reason.trim() };
      } else if (!window.confirm('Add this money to the player wallet?')) {
        return;
      }
      const result = await approveVerification(id, payload);
      showToast(result.message || 'Deposit approved.', 'success');
    } else if (action === 'reject') {
      const reason = window.prompt('Reason for rejecting this deposit?');
      if (reason === null) return;
      if (reason.trim().length < 3) {
        showToast('Please write a short reason so the player understands.', 'error');
        return;
      }
      const result = await rejectVerification(id, reason.trim());
      showToast(result.message || 'Deposit rejected.', 'success');
    }
  } catch (error) {
    showToast(errorMessage(error, 'Action failed. Please try again.'), 'error');
  } finally {
    fetchVerifications().catch(() => undefined);
  }
};

const fetchHistory = async () => {
  try {
    const { data: history } = await api.get('/admin/history');
    const tbody = document.getElementById('history-table-body');
    if (!tbody) return;

    if (!history || history.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="padding: 10px; text-align: center; color: #888;">No games played yet.</td></tr>';
      return;
    }

    tbody.innerHTML = history.map((game) => `
      <tr style="border-bottom: 1px solid #222;">
        <td style="padding: 10px; font-family: monospace; color: #888;">#${escapeHtml(game.id.length > 12 ? game.id.split('-')[0] : game.id)}</td>
        <td style="padding: 10px;">${new Date(game.endTime).toLocaleString()}</td>
        <td style="padding: 10px; font-weight: bold; color: #fff;">${game.winningNumber ?? '-'}</td>
        <td style="padding: 10px; color: #4ade80;">${Number(game.prizePool).toFixed(2)} ETB</td>
        <td style="padding: 10px; color: #ffcc00;">${Number(game.platformFee || 0).toFixed(2)} ETB</td>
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
          <div class="payout-fee">Gross ${gross} ETB · Fee ${fee} ETB · Ref ${escapeHtml(payout.reference || '-')}</div>
          <input class="payout-ref-input" data-ref-input placeholder="Telebirr transaction reference (optional)" />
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
        const telebirrRef = card?.querySelector('[data-ref-input]')?.value.trim() || '';
        button.disabled = true;
        try {
          const result = await approvePayout(id, telebirrRef);
          showToast(result?.message || 'Marked as paid.', 'success');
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

const fetchReferrals = async () => {
  const tbody = document.getElementById('referrals-table-body');
  const rulesLine = document.getElementById('referral-rules');

  try {
    const data = await getAdminReferrals();
    const rules = data?.rules || {};
    const money = (value) => `${Number(value || 0).toFixed(2)} ETB`;

    if (rulesLine) {
      const noReward = Number(rules.bonus || 0) <= 0 && Number(rules.commissionPct || 0) <= 0;
      rulesLine.textContent =
        `${money(rules.bonus)} one-time bonus when the friend deposits ` +
        `${money(rules.minDeposit)} or more, plus ${Number(rules.commissionPct || 0)}% of each deposit. ` +
        `Cap: ${money(rules.maxPerUser)} per user.` +
        (noReward ? ' Set a bonus or a commission above 0, or no referral reward is paid.' : '');
    }

    if (!tbody) return;
    const rows = data?.referrals || [];
    if (rows.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="6" style="padding: 10px; text-align: center; color: #888;">No invited friends yet.</td></tr>';
      return;
    }

    const statusColor = (status) =>
      status === 'Paid' ? '#4ade80' : status === 'Due' ? '#ffcc00' : '#888888';

    tbody.innerHTML = rows
      .map(
        (row) => `
      <tr style="border-bottom: 1px solid #222;">
        <td style="padding: 10px;">${escapeHtml(row.name)}</td>
        <td style="padding: 10px;">${escapeHtml(row.referrerName)}</td>
        <td style="padding: 10px;">${new Date(row.joinedAt).toLocaleDateString()}</td>
        <td style="padding: 10px;">${money(row.depositTotal)}</td>
        <td style="padding: 10px; color: #4ade80;">${money(row.reward)}</td>
        <td style="padding: 10px; color: ${statusColor(row.status)};">${escapeHtml(row.status)}</td>
      </tr>`
      )
      .join('');
  } catch (error) {
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="6" style="padding: 10px; text-align: center; color: #ff6666;">${escapeHtml(
        errorMessage(error, 'Failed to load referrals.')
      )}</td></tr>`;
    }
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
      fetchReferrals();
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

  const money = (value) => `${Number(value || 0).toFixed(2)} ETB`;

  container.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 14px;">
      <h3 style="margin: 0;">Platform Statistics</h3>
      <span class="live-tag">● Live · ${new Date().toLocaleTimeString()}</span>
    </div>
    <div class="stat-grid">
      <div class="stat-card">
        <div class="stat-value">${data.totalUsers ?? 0}</div>
        <div class="stat-label">Total Users</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${data.totalGames ?? 0}</div>
        <div class="stat-label">Games Played</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${money(data.rakeRevenue)}</div>
        <div class="stat-label">Rake Revenue</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${money(data.bonusesGiven)}</div>
        <div class="stat-label">Bonus Given</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${money(data.referralCommissions)}</div>
        <div class="stat-label">Referral Paid</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${money(data.totalRevenue)}</div>
        <div class="stat-label">Total Revenue</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${money(data.totalDeposits)}</div>
        <div class="stat-label">Total Deposits</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${money(data.totalWagers)}</div>
        <div class="stat-label">Total Wagered</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${data.livePlayers ?? 0}</div>
        <div class="stat-label">Live Players</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${data.totalReferrals ?? 0}</div>
        <div class="stat-label">Invited Friends</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${data.pendingWithdrawals ?? 0}</div>
        <div class="stat-label">Pending Payouts</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${money(data.pendingPayoutAmount)}</div>
        <div class="stat-label">Pending Amount</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${money(data.liability)}</div>
        <div class="stat-label">Player Liability</div>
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

  const setChecked = (id, value) => {
    const input = document.getElementById(id);
    if (!input || value === undefined || value === null) return;
    input.checked = Boolean(value);
  };

  setValue('input-interval', settings.gameIntervalSec);
  setValue('input-draw-interval', settings.drawIntervalSec);
  setValue('input-max-cards', settings.maxCardsPerGame);
  setValue('input-min-players', settings.minPlayersToStart);
  setValue('input-card-price', settings.cardPrice);
  setValue('input-platform-fee-mode', settings.platformFeeMode);
  setValue('input-platform-fee', settings.platformFeePct);
  setValue('input-platform-fee-flat', settings.platformFeeFlat);
  setValue('input-withdrawal-fee', settings.withdrawalFee);
  setValue('input-withdrawal-fee-mode', settings.withdrawalFeeMode);
  setValue('input-withdrawal-fee-pct', settings.withdrawalFeePct);
  setValue('input-withdrawal-fee-min', settings.withdrawalFeeMin);
  setValue('input-withdrawal-fee-max', settings.withdrawalFeeMax);
  setValue('input-min-withdrawal', settings.minWithdrawal);
  setValue('input-min-games', settings.minGamesPlayed);
  setValue('input-welcome-bonus', settings.welcomeBonus);
  setValue('input-deposit-min', settings.depositMin);
  setValue('input-deposit-max', settings.depositMax);
  setValue('input-deposit-daily', settings.depositDailyLimit);
  setValue('input-wager-multiplier', settings.wagerMultiplier);
  setValue('input-bonus-cap', settings.bonusWinCap);
  setChecked('input-bonus-cap-enabled', settings.bonusWinCapEnabled);
  setValue('input-referral-bonus', settings.referralBonus);
  setValue('input-referral-min-deposit', settings.referralMinDeposit);
  setValue('input-referral-commission', settings.referralCommissionPct);
  setValue('input-referral-max', settings.referralMaxPerUser);
  setValue('input-streak-rewards', settings.streakRewards);
  setChecked('input-streak-enabled', settings.streakEnabled);
  setChecked('input-ticker-enabled', settings.tickerEnabled);
  setChecked('input-live-enabled', settings.liveCountEnabled);
  setValue('auto-broadcast-msg', settings.autoAdvertMessage);
  setValue('auto-broadcast-img', settings.autoAdvertImageUrl);
  setValue('auto-broadcast-vid', settings.autoAdvertVideoUrl);
  setValue('input-auto-time', settings.autoAdvertTime);
  setValue('input-contact-agent', settings.contactAgentUsername || '');
  initRoomsEditor(settings.rooms);
  updateFeePreview();
};

init();

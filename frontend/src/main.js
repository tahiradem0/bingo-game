import './style.css';
import { syncUser, verifyDeposit, errorMessage, getApiBaseUrl } from './api.js';
import { socket, refreshSocketAuth } from './socket.js';
import { showToast, escapeHtml } from './utils.js';
import { renderNavigation } from './components/Navigation.js';
import { renderPlay } from './components/Play.js';
import { renderWallet } from './components/Wallet.js';
import { renderDeposit, renderWithdraw } from './components/Transactions.js';

const app = document.getElementById('app');
let activeTab = 'play';
let currentUserId = null;

// Create view containers
const views = {
  play: document.createElement('div'),
  deposit: document.createElement('div'),
  wallet: document.createElement('div'),
  withdraw: document.createElement('div'),
  rules: document.createElement('div')
};

// Initialize App
const init = async () => {
  try {
    // Sync user with backend
    const me = await syncUser();
    currentUserId = me?.id ?? null;
    // The session token now exists; reconnect so the socket can join the
    // user's private room for payout updates.
    refreshSocketAuth();

    // Check for Chapa return tx_ref and verify
    const urlParams = new URLSearchParams(window.location.search);
    let txRef = urlParams.get('tx_ref');
    
    // Fallback if tx_ref was appended to the hash by Telegram Mini App parameters
    if (!txRef) {
      const match = window.location.href.match(/[?&]tx_ref=([^&#]+)/);
      if (match) txRef = match[1];
    }

    // Auto-verify if there is a pending tx from local storage
    if (!txRef) {
      txRef = localStorage.getItem('pending_deposit_tx');
    }

    if (txRef) {
      try {
        const res = await verifyDeposit(txRef);
        if (res.success) {
          showToast(res.message, 'success');
          localStorage.removeItem('pending_deposit_tx');
        } else if (res.status === 'FAILED') {
          localStorage.removeItem('pending_deposit_tx');
        }
      } catch(e) {
        console.error('Failed to verify deposit:', e);
      }
      // Remove tx_ref from URL so it doesn't trigger again on refresh
      window.history.replaceState({}, document.title, window.location.pathname + window.location.hash.replace(/[?&]tx_ref=[^&#]+/, ''));
    }

    // Setup views
    for (const [id, el] of Object.entries(views)) {
      el.id = `view-${id}`;
      el.className = `view ${id === activeTab ? 'active' : ''}`;
      app.appendChild(el);
    }

    // Initialize Rules View
    views.rules.innerHTML = `
      <div class="glass wallet-card" style="text-align: left;">
        <h2 style="text-align: center; color: var(--text-dark);">Game Rules</h2>
        
        <div style="background: rgba(255, 255, 255, 0.5); padding: 15px; border-radius: 12px; margin-bottom: 15px; border: 2px solid #4cd964;">
          <h3 style="color: #248a3d; margin-bottom: 10px;">✅ Valid BINGO Conditions</h3>
          <ul style="color: var(--text-dark); margin-left: 20px; line-height: 1.6; font-weight: 600;">
            <li>Complete horizontal line (5 numbers)</li>
            <li>Complete vertical line (5 numbers)</li>
            <li>Complete diagonal line (5 numbers)</li>
            <li>All four corners marked</li>
          </ul>
        </div>

        <div style="background: rgba(255, 59, 48, 0.1); padding: 15px; border-radius: 12px; margin-bottom: 15px; border: 2px solid #ff3b30;">
          <h3 style="color: #ff3b30; margin-bottom: 10px;">⚠️ False BINGO Penalty</h3>
          <p style="color: var(--text-dark); font-weight: 600; margin-bottom: 10px;">If you call BINGO without completing a valid pattern, you will be penalized:</p>
          <ul style="color: var(--text-dark); margin-left: 20px; line-height: 1.6; font-weight: 600;">
            <li>Immediate removal from current game</li>
            <li>Loss of the card entry fee</li>
            <li>BINGO button will be disabled for the round</li>
          </ul>
        </div>
        
        <div style="background: rgba(90, 200, 250, 0.2); padding: 15px; border-radius: 12px; border: 2px solid #5ac8fa;">
          <h3 style="color: #0083b0; margin-bottom: 10px;">✨ Pro Tips to Avoid Penalties</h3>
          <ul style="color: var(--text-dark); margin-left: 20px; line-height: 1.6; font-weight: 600;">
            <li>Double-check your pattern before clicking BINGO!</li>
            <li>Make sure you have exactly 5 numbers in a line.</li>
            <li>Verify all four corners are marked for corner wins.</li>
            <li>There's no rush! Take your time to verify.</li>
          </ul>
        </div>
      </div>
    `;

    // Render Navigation
    const nav = renderNavigation(activeTab, switchTab);
    document.body.appendChild(nav);

    // Initial render of the active tab
    loadView(activeTab);

    // Notify Telegram WebApp is ready
    if (window.Telegram?.WebApp) {
      window.Telegram.WebApp.ready();
      window.Telegram.WebApp.expand();
    }

  } catch (error) {
    console.error('Initialization error:', error);
    const detail = errorMessage(error, 'The game server did not respond.');
    app.innerHTML = `
      <div style="text-align:center; margin-top:40px; padding: 0 20px;">
        <h2>Failed to connect to server.</h2>
        <p style="margin-top: 12px; color: #ffb3ad; font-weight: 600;">${escapeHtml(detail)}</p>
        <p style="margin-top: 12px; font-size: 0.9rem; color: var(--text-muted);">
          If the server is starting up, wait a few seconds and tap retry.
        </p>
        <p style="margin-top: 12px; font-size: 0.7rem; color: var(--text-muted); opacity: 0.7; word-break: break-all;">
          ${escapeHtml(getApiBaseUrl())}
        </p>
        <button class="btn" onclick="window.location.reload()" style="margin-top: 20px;">Retry Connection</button>
      </div>
    `;
  }
};

const switchTab = (tabId) => {
  if (tabId === activeTab) return;
  
  // Hide current
  views[activeTab].classList.remove('active');
  document.querySelector(`.nav-item[data-tab="${activeTab}"]`).classList.remove('active');
  
  // Show new
  activeTab = tabId;
  views[activeTab].classList.add('active');
  document.querySelector(`.nav-item[data-tab="${activeTab}"]`).classList.add('active');

  loadView(activeTab);
};

const loadView = (tabId) => {
  switch(tabId) {
    case 'play':
      renderPlay(views.play);
      break;
    case 'wallet':
      renderWallet(views.wallet);
      break;
    case 'deposit':
      renderDeposit(views.deposit);
      break;
    case 'withdraw':
      renderWithdraw(views.withdraw);
      break;
  }
};

// Start the application. Inside Telegram we skip the landing click and boot
// immediately; in a normal browser the landing button remains as a fallback.
const btnLandingPlay = document.getElementById('btn-landing-play');
const landingProgressContainer = document.getElementById('landing-progress-container');
const landingProgressFill = document.getElementById('landing-progress-fill');
const landingProgressText = document.getElementById('landing-progress-text');
const landingPage = document.getElementById('landing-page');
const appContainer = document.getElementById('app');

const boot = (showProgress) => {
  if (showProgress && landingProgressContainer) {
    btnLandingPlay.style.display = 'none';
    landingProgressContainer.style.display = 'block';
    if (landingProgressFill) landingProgressFill.style.width = '35%';
    if (landingProgressText) landingProgressText.innerText = 'Connecting...';
  }

  return init().then(() => {
    const hideLanding = () => {
      if (landingPage) {
        landingPage.style.opacity = '0';
        setTimeout(() => {
          landingPage.style.display = 'none';
        }, 300);
      }
      appContainer.style.display = 'block';
    };

    if (showProgress) {
      if (landingProgressFill) landingProgressFill.style.width = '100%';
      if (landingProgressText) landingProgressText.innerText = 'Ready!';
      setTimeout(hideLanding, 150);
    } else {
      hideLanding();
    }
  });
};

const inTelegram = Boolean(window.Telegram?.WebApp?.initData);
const browserAllowed = import.meta.env.DEV || import.meta.env.VITE_ALLOW_BROWSER === 'true';

// Auto-verify a pending Chapa deposit when the user comes back to the app.
let verifyingPending = false;
const verifyPendingDeposit = async () => {
  if (!inTelegram || verifyingPending) return;
  const txRef = localStorage.getItem('pending_deposit_tx');
  if (!txRef) return;

  verifyingPending = true;
  try {
    const result = await verifyDeposit(txRef);
    if (result.success) {
      localStorage.removeItem('pending_deposit_tx');
      showToast(result.message || 'Deposit verified!', 'success');
      if (activeTab === 'deposit' || activeTab === 'wallet') loadView(activeTab);
    } else if (result.status === 'FAILED') {
      localStorage.removeItem('pending_deposit_tx');
    }
  } catch {
    // Payment is probably still being processed; the manual button remains.
  } finally {
    verifyingPending = false;
  }
};

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) verifyPendingDeposit();
});
window.addEventListener('focus', verifyPendingDeposit);

// Live payout status updates for the signed-in user only.
socket.on('payout_updated', (data) => {
  if (!data || !currentUserId || data.userId !== currentUserId) return;
  const paid = data.status === 'COMPLETED';
  showToast(
    paid ? 'Your withdrawal was paid.' : 'Withdrawal rejected — funds returned.',
    paid ? 'success' : 'error'
  );
  if (activeTab === 'wallet' || activeTab === 'withdraw') loadView(activeTab);
});

if (inTelegram) {
  if (window.Telegram.WebApp) {
    window.Telegram.WebApp.ready();
    window.Telegram.WebApp.expand();
  }
  boot(false);
  verifyPendingDeposit();
} else if (browserAllowed) {
  if (btnLandingPlay) btnLandingPlay.addEventListener('click', () => boot(true));
  else boot(false);
} else {
  const botUrl = import.meta.env.VITE_TELEGRAM_BOT_URL;
  landingPage.innerHTML = `
    <div class="landing-content" style="text-align:center; padding: 20px;">
      <img src="/logo.png" alt="Relax Bingo" class="landing-logo" onerror="this.style.display='none'" />
      <h2 style="margin-bottom: 12px;">Open Relax Bingo in Telegram</h2>
      <p style="margin-bottom: 20px; color: #ddd;">This game is a Telegram Mini App. Open it from the Relax Bingo bot to play.</p>
      ${botUrl ? `<a class="btn" href="${botUrl}" target="_blank" rel="noopener">Open Telegram Bot</a>` : ''}
    </div>
  `;
}

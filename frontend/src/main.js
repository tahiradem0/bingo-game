import './style.css';
import './ui.css';
import { syncUser, verifyDeposit, errorMessage, getApiBaseUrl, hasUrlAuth } from './api.js';
import { socket, refreshSocketAuth } from './socket.js';
import { showToast, escapeHtml } from './utils.js';
import { renderNavigation } from './components/Navigation.js';
import { renderPlay } from './components/Play.js';
import { renderWallet } from './components/Wallet.js';
import { renderDeposit, renderWithdraw } from './components/Transactions.js';

const app = document.getElementById('app');
let activeTab = 'play';
let currentUserId = null;

// Connection health banner: visible while the socket is trying to reconnect.
const reconnectBanner = document.createElement('div');
reconnectBanner.id = 'reconnect-banner';
reconnectBanner.className = 'reconnect-banner';
reconnectBanner.innerHTML = '<span class="reconnect-spinner" aria-hidden="true"></span> Reconnecting…';
document.body.appendChild(reconnectBanner);

const setConnectionState = (online) => {
  reconnectBanner.classList.toggle('visible', !online);
};
socket.on('connect', () => setConnectionState(true));
socket.on('disconnect', () => setConnectionState(false));
socket.on('connect_error', () => setConnectionState(false));
socket.io.on('reconnect_attempt', () => setConnectionState(false));
window.addEventListener('offline', () => setConnectionState(false));
window.addEventListener('online', () => setConnectionState(socket.connected));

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
      <div class="rules-page">
        <h2 class="rules-title">የጨዋታ ህጎች</h2>

        <div class="rule-card rule-how">
          <h3>🎯 እንዴት እንደሚጫወቱ</h3>
          <ol>
            <li>የካርድ ዋጋ ይክፈዱ።</li>
            <li>ቁጥሮች ሲጠሩ በካርድዎ ላይ ምልክት ያድርጉ።</li>
            <li>መስመር ሲሞላ <b>BINGO</b> በራሱ ይጠራል። ምንም መጫን አያስፈልግም።</li>
          </ol>
        </div>

        <div class="rule-card rule-ok">
          <h3>✅ ትክክለኛ ቢንጎ (BINGO)</h3>
          <p>ከሚከተሉት አንዱ ሲሟላ ቢንጎ ማለት ይችላሉ፦</p>
          <ul>
            <li>አግድም መስመር ሙሉ ሆኖ (5 ቁጥሮች)</li>
            <li>ቁመት መስመር ሙሉ ሆኖ (5 ቁጥሮች)</li>
            <li>ሰያፍ መስመር ሙሉ ሆኖ (5 ቁጥሮች)</li>
            <li>አራቱም ማዕዘኖች ምልክት ሲደረግባቸው</li>
          </ul>
        </div>

        <div class="rule-card rule-no">
          <h3>⚠️ የተሳሳተ ቢንጎ ቅጣት</h3>
          <p>መስመር ሳይሞላ ቢንጎ ብለው ካሉ፦</p>
          <ul>
            <li>ከጨዋታው ወዲያውኑ ይወገዳሉ።</li>
            <li>የካርዱ ክፍያ ይጠፋል።</li>
            <li>የቢንጎ ቁልፍ ለዚህ ዙር ይዘጋል።</li>
          </ul>
        </div>

        <div class="rule-card rule-tip">
          <h3>💡 ቅጣትን ለማስወገድ ምክሮች</h3>
          <ul>
            <li>ቢንጎ ከመጫንዎ በፊት ካርድዎን በደንብ ይመልከቱ።</li>
            <li>በመስመሩ ላይ በትክክል 5 ቁጥሮች መሆናቸውን ያረጋግጡ።</li>
            <li>በማዕዘን ለማሸነፍ አራቱም ማዕዘኖች ምልክት መደረጋቸውን ያረጋግጡ።</li>
            <li>ግጧሪ የለም። በሰከናውነት ያረጋግጡ።</li>
          </ul>
        </div>

        <div class="rule-card rule-bonus">
          <h3>🎁 ጉርሻ እና ማሸነፊያ</h3>
          <ul>
            <li>የእንኳን ደህና መጡ ጉርሻ ለመጫወት ብቻ ነው።</li>
            <li>ከጉርሻ የተገኘ ማሸነፊያ ከ5 እጥፍ ጨዋታ በኋላ ይከፈታል።</li>
            <li>የማሸነፊያ መጠኑ በዋሌት ውስጥ ይታያል።</li>
          </ul>
        </div>

        <div class="rule-card rule-referral">
          <h3>👥 ጓደኛ ይጋብዙ እና የዕለት ተዕለት ስትሪክ</h3>
          <ul>
            <li>ጓደኛዎ ሲመዘገብና ቢያንስ የሚፈለገውን መጠን ሲያስገባ ጉርሻ ያገኛሉ።</li>
            <li>በየቀኑ በመግባት የስትሪክ ጉርሻዎን በእጅዎ ይውሰዱ።</li>
            <li>7 ቀናትን ሲሞሉ ትልቁ ጉርሻ ይጠብቅዎታል።</li>
          </ul>
        </div>

        <div class="rule-card rule-money">
          <h3>💳 ተቀማጭ እና ወጪ</h3>
          <ul>
            <li>ዝቅተኛው ተቀማጭ እና የቀን ገደብ በመተግባሪያው ላይ ይታያል።</li>
            <li>ወጪ ከተጠየቀ በኋላ በአስተዳዳሪ ይፈተሻል።</li>
            <li>የTelebirr ማጣቀሻ ቁጥር ከተከፈለ በኋላ በዋሌትዎ ይታያል።</li>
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

// Tab order used by the left/right swipe on touch screens.
const TAB_ORDER = ['play', 'deposit', 'wallet', 'withdraw', 'rules'];

const switchTab = (tabId, direction = 0) => {
  if (tabId === activeTab) return;
  
  // Hide current
  views[activeTab].classList.remove('active');
  document.querySelector(`.nav-item[data-tab="${activeTab}"]`).classList.remove('active');
  
  // Show new
  activeTab = tabId;
  views[activeTab].classList.add('active');
  const activeView = views[activeTab];
  activeView.classList.remove('slide-in-left', 'slide-in-right');
  if (direction) {
    void activeView.offsetWidth;
    activeView.classList.add(direction > 0 ? 'slide-in-left' : 'slide-in-right');
  }
  document.querySelector(`.nav-item[data-tab="${activeTab}"]`).classList.add('active');

  loadView(activeTab);
};

// Swipe left or right to move to the next or previous page.
let swipeStartX = 0;
let swipeStartY = 0;
let swipeTracking = false;

const SWIPE_BLOCKERS =
  '.howto-overlay, #celebration-overlay, .bottom-nav, .card-shelf, .ticker-viewport, .howto-steps, input, textarea, select, button, a';

app.addEventListener(
  'touchstart',
  (event) => {
    swipeTracking = false;
    if (event.touches.length !== 1) return;
    if (event.target.closest?.(SWIPE_BLOCKERS)) return;
    swipeStartX = event.touches[0].clientX;
    swipeStartY = event.touches[0].clientY;
    swipeTracking = true;
  },
  { passive: true }
);

app.addEventListener(
  'touchend',
  (event) => {
    if (!swipeTracking) return;
    swipeTracking = false;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - swipeStartX;
    const dy = touch.clientY - swipeStartY;
    // Ignore short moves and mostly vertical scrolls.
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;

    const index = TAB_ORDER.indexOf(activeTab);
    if (index === -1) return;
    const nextIndex = index + (dx < 0 ? 1 : -1);
    if (nextIndex < 0 || nextIndex >= TAB_ORDER.length) return;
    switchTab(TAB_ORDER[nextIndex], dx < 0 ? 1 : -1);
  },
  { passive: true }
);

const loadView = (tabId) => {
  // Money pages use a plain black theme: serious, high-contrast, easy to read.
  document.body.classList.toggle('txn-mode', tabId === 'deposit' || tabId === 'withdraw');
  // The Play tab sits on a pool-table background drawn in CSS.
  document.body.classList.toggle('play-mode', tabId === 'play');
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

const browserAllowed = import.meta.env.DEV || import.meta.env.VITE_ALLOW_BROWSER === 'true';

// Telegram Web and Telegram Desktop can fill initData a moment after the page
// loads. Check the platform flag too, so a Mini App opened from the bot menu
// never shows the "open in Telegram" page inside Telegram.
const detectTelegram = () => {
  const wa = window.Telegram?.WebApp;
  if (!wa) return false;
  if (wa.initData) return true;
  if (wa.initDataUnsafe?.user) return true;
  const platform = String(wa.platform || '').toLowerCase();
  if (platform && platform !== 'unknown') return true;
  return Boolean(window.TelegramWebviewProxy || window.TelegramWebviewProxyProto);
};

const waitForTelegram = async (timeoutMs = 1500) => {
  if (detectTelegram()) return true;
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (detectTelegram()) return true;
  }
  return false;
};

let isTelegramApp = false;

// Auto-verify a pending Chapa deposit when the user comes back to the app.
let verifyingPending = false;
const verifyPendingDeposit = async () => {
  if (!isTelegramApp || verifyingPending) return;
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
  const ref = data.telebirrRef ? ` Ref: ${data.telebirrRef}.` : '';
  showToast(
    paid ? `Your withdrawal was paid.${ref}` : 'Withdrawal rejected — funds returned.',
    paid ? 'success' : 'error'
  );
  if (activeTab === 'wallet' || activeTab === 'withdraw') loadView(activeTab);
});

// Automatic receipt decisions arrive from the server (background verification
// or an admin decision).
socket.on('deposit_updated', (data) => {
  if (!data || !currentUserId || data.userId !== currentUserId) return;

  // The bank was slow. The deposit stays pending and the player is told to wait.
  if (data.status === 'PENDING') {
    showToast(
      data.message || 'Still checking your payment. Please wait.',
      'info'
    );
    return;
  }

  const confirmed = data.status === 'COMPLETED';
  showToast(
    data.message ||
      (confirmed
        ? `Deposit confirmed: ${Number(data.amount || 0).toFixed(2)} ETB added.`
        : 'Deposit not confirmed. Contact support if you paid.'),
    confirmed ? 'success' : 'error'
  );
  localStorage.removeItem('pending_deposit_tx');
  if (activeTab === 'deposit' || activeTab === 'wallet') loadView(activeTab);
});

(async () => {
  isTelegramApp = await waitForTelegram();
  if (isTelegramApp || hasUrlAuth()) {
    isTelegramApp = true;
    if (window.Telegram?.WebApp) {
      window.Telegram.WebApp.ready();
      window.Telegram.WebApp.expand();
    }
    boot(false);
    verifyPendingDeposit();
  } else if (browserAllowed) {
    if (btnLandingPlay) btnLandingPlay.addEventListener('click', () => boot(true));
    else boot(false);
  } else {
    const botUrl = import.meta.env.VITE_TELEGRAM_BOT_URL || 'https://t.me/relaxbingo0_bot';
    landingPage.innerHTML = `
      <div class="landing-content" style="text-align:center; padding: 20px;">
        <h2 style="margin-bottom: 12px;">Open Relax Bingo in Telegram</h2>
        <p style="margin-bottom: 20px; color: #ddd;">This game is a Telegram Mini App. Open it from the Relax Bingo bot to play.</p>
        ${botUrl ? `<a class="btn" href="${botUrl}" target="_blank" rel="noopener">Open Telegram Bot</a>` : ''}
      </div>
    `;
  }
})();

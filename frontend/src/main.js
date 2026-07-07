import './style.css';
import { syncUser, verifyDeposit } from './api.js';
import { showToast } from './utils.js';
import { renderNavigation } from './components/Navigation.js';
import { renderPlay } from './components/Play.js';
import { renderWallet } from './components/Wallet.js';
import { renderDeposit, renderWithdraw } from './components/Transactions.js';

const app = document.getElementById('app');
let activeTab = 'play';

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
    await syncUser();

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
            <li>Loss of entry fee (10 ETB)</li>
            <li>BINGO button will be disabled</li>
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
    app.innerHTML = `
      <div style="text-align:center; margin-top:50px;">
        <h2>Failed to connect to server.</h2>
        <p>The database might be waking up from sleep mode.</p>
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

// Start the application (Splash Screen Logic)
const btnLandingPlay = document.getElementById('btn-landing-play');
const landingProgressContainer = document.getElementById('landing-progress-container');
const landingProgressFill = document.getElementById('landing-progress-fill');
const landingProgressText = document.getElementById('landing-progress-text');
const landingPage = document.getElementById('landing-page');
const appContainer = document.getElementById('app');

if (btnLandingPlay) {
  btnLandingPlay.addEventListener('click', () => {
    btnLandingPlay.style.display = 'none';
    landingProgressContainer.style.display = 'block';
    
    // Start data fetching concurrently with the progress bar animation!
    const initPromise = init();
    
    let progress = 0;
    const interval = setInterval(() => {
      progress += Math.floor(Math.random() * 15) + 5; // increment 5-20%
      if (progress > 100) progress = 100;
      
      landingProgressFill.style.width = `${progress}%`;
      landingProgressText.innerText = `Loading... ${progress}%`;
      
      if (progress === 100) {
        clearInterval(interval);
        
        // Wait for data fetching to complete before fading out!
        initPromise.then(() => {
          setTimeout(() => {
            landingPage.style.opacity = '0';
            setTimeout(() => {
              landingPage.style.display = 'none';
              appContainer.style.display = 'block';
            }, 500);
          }, 200);
        });
      }
    }, 200);
  });
} else {
  appContainer.style.display = 'block';
  init();
}

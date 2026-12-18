import { deposit, withdraw, verifyDeposit, getConfig, getUser, getWithdrawals, errorMessage } from '../api.js';
import { showToast, escapeHtml } from '../utils.js';

const formatMoney = (value) => Number(value || 0).toFixed(2);

const METHOD_TITLES = {
  TELEBIRR: 'Telebirr',
  CBE: 'Commercial Bank of Ethiopia',
  BOA: 'Bank of Abyssinia'
};

const METHOD_LOGOS = {
  TELEBIRR: '/logos/telebirr.jpg',
  CBE: '/logos/cbe.jpg',
  BOA: '/logos/boa.jpg'
};

const methodLogo = (method, extraClass = '') =>
  METHOD_LOGOS[method]
    ? `<img class="pay-method-logo ${extraClass}" src="${METHOD_LOGOS[method]}" alt="" loading="lazy">`
    : '';


const SUPPORT_LINK = 'https://t.me/relaxbingo0_bot';
let supportLinkCache = '';

let manualTimer = null;
let pendingTimer = null;

const stopPendingWatch = () => {
  if (pendingTimer) clearInterval(pendingTimer);
  pendingTimer = null;
};

// The deposit page checks a pending payment by itself. The player never has to
// press a button: the balance and the message update on their own.
const watchPendingDeposit = (container, txRef) => {
  stopPendingWatch();
  let busy = false;
  const tick = async () => {
    if (busy) return;
    if (!document.body.contains(container)) {
      stopPendingWatch();
      return;
    }
    busy = true;
    try {
      const result = await verifyDeposit(txRef);
      if (result.success) {
        stopPendingWatch();
        localStorage.removeItem('pending_deposit_tx');
        showToast(result.message || 'Payment verified!', 'success');
        renderDeposit(container);
        return;
      }
      if (result.status === 'FAILED') {
        stopPendingWatch();
        localStorage.removeItem('pending_deposit_tx');
        showToast(result.message || 'This payment could not be confirmed.', 'error');
        renderDeposit(container);
      }
    } catch {
      // Still waiting. Try again on the next tick.
    } finally {
      busy = false;
    }
  };
  pendingTimer = setInterval(tick, 4000);
};

// The contact agent username is set in the Admin Panel. Read it from the
// server config so the link always opens the right Telegram account.
const resolveSupportLink = async () => {
  if (supportLinkCache) return supportLinkCache;
  try {
    const cfg = await getConfig();
    if (cfg?.supportUrl) {
      supportLinkCache = cfg.supportUrl;
      return supportLinkCache;
    }
  } catch {
    // Use the fallback bot link below.
  }
  return SUPPORT_LINK;
};

const openSupport = async () => {
  const link = await resolveSupportLink();
  if (window.Telegram?.WebApp?.openTelegramLink) {
    window.Telegram.WebApp.openTelegramLink(link);
  } else {
    window.open(link, '_blank');
  }
};

// Manual mode: the player picks a method, pays, then confirms the payment.
// The first screen picks the amount and method. The second screen shows the
// account to pay with a timer, like a normal payment page.
const renderManualDeposit = (container, ctx, step = 'amount', draft = null) => {
  const { accountList, depMin, depMax, dailyLimit, manualNote, pendingTx } = ctx;
  const savedPhone = ctx.savedPhone;

  if (manualTimer) {
    clearInterval(manualTimer);
    manualTimer = null;
  }
  stopPendingWatch();

  // Step 3: the player sends the transaction number for a check.
  if (step === 'verify' && draft) {
    renderVerifyStep(container, ctx, draft);
    return;
  }

  if (step !== 'pay' || !draft) {
    const notes = manualNote || 'Send the exact amount. A different amount can fail the check.';
    const noAccounts = accountList.length === 0;

    container.innerHTML = `
      <div class="txn-page">
        <h1 class="txn-title">Deposit</h1>
        <p class="txn-sub">Pay by Telebirr or bank transfer, then confirm your payment.</p>

        <div class="txn-card">
          <label class="txn-field">
            <span>Amount (ETB) <em class="txn-range">(${formatMoney(depMin)} - ${formatMoney(depMax)} ETB)</em></span>
            <input type="number" id="dep-amount" placeholder="${depMin}" min="${depMin}" max="${depMax}" value="${depMin}" inputmode="numeric">
          </label>

          <div class="pay-quick" id="dep-quick">
            ${[100, 300, 500, 1000, 3000, 5000]
              .filter((value) => value >= depMin && value <= depMax)
              .map((value) => `<button type="button" data-amount="${value}">${value}</button>`)
              .join('')}
          </div>

          <p class="pay-section-title">Select payment method</p>

          ${noAccounts
        ? `<div class="txn-banner warn">Deposits are paused. Please ask support for the payment number.</div>`
        : `<div class="pay-methods" id="pay-methods">
                   ${accountList
          .map(
            (account, index) => `
                         <button type="button" class="pay-method${index === 0 ? ' selected' : ''}" data-account="${escapeHtml(
              account.id
            )}">
                           ${methodLogo(account.method)}
                           <span class="pay-method-text">
                             <strong>${escapeHtml(METHOD_TITLES[account.method] || account.method)}</strong>
                             <small>${escapeHtml(account.number)}${account.name ? ` · ${escapeHtml(account.name)}` : ''
              }</small>
                           </span>
                           <span class="pay-method-check" aria-hidden="true">✓</span>
                         </button>`
          )
          .join('')}
                 </div>`
      }

          <p class="txn-note">${escapeHtml(notes)}</p>

          <button id="btn-deposit" class="btn txn-submit" ${noAccounts ? 'disabled' : ''}>Deposit</button>

          <div class="txn-guide">
            <p class="txn-guide-title">How to deposit</p>
            <ol>
              <li>Enter the amount you want to add.</li>
              <li>Choose Telebirr or your bank.</li>
              <li>Send the exact amount to the account number shown.</li>
              <li>Tap I've Paid and enter the transaction number. We check it and update your balance.</li>
            </ol>
          </div>
        </div>
      </div>
    `;

    if (pendingTx) watchPendingDeposit(container, pendingTx);

    const depAmountInput = document.getElementById('dep-amount');
    const markQuick = () => {
      document.querySelectorAll('#dep-quick button').forEach((item) => {
        item.classList.toggle('active', Number(item.dataset.amount) === Number(depAmountInput?.value));
      });
    };
    markQuick();
    depAmountInput?.addEventListener('input', markQuick);
    document.getElementById('dep-quick')?.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-amount]');
      if (!button || !depAmountInput) return;
      depAmountInput.value = button.dataset.amount;
      markQuick();
    });

    document.getElementById('pay-methods')?.addEventListener('click', (event) => {
      const button = event.target.closest('.pay-method');
      if (!button) return;
      document.querySelectorAll('.pay-method').forEach((item) => {
        item.classList.toggle('selected', item === button);
      });
    });

    document.getElementById('btn-deposit')?.addEventListener('click', () => {
      const amount = parseFloat(document.getElementById('dep-amount').value);
      const selected = document.querySelector('.pay-method.selected');
      const account = accountList.find((item) => item.id === selected?.dataset.account) || accountList[0];

      if (!amount || amount < depMin) {
        return showToast(`Please enter at least ${formatMoney(depMin)} ETB.`, 'error');
      }
      if (amount > depMax) {
        return showToast(`The maximum single deposit is ${formatMoney(depMax)} ETB.`, 'error');
      }
      if (!account) return showToast('Payment is not set up. Please try later.', 'error');

      renderManualDeposit(
        container,
        ctx,
        'pay',
        { amount, account, expiresAt: Date.now() + 30 * 60 * 1000 }
      );
    });
    return;
  }

  const { amount, account } = draft;
  const methodTitle = METHOD_TITLES[account.method] || account.method;
  const note = manualNote || 'After you pay, tap I\'ve Paid and enter the transaction number.';

  container.innerHTML = `
    <div class="txn-page">
      <div class="pay-head">
        <button id="btn-pay-back" class="pay-back" type="button" aria-label="Back">←</button>
        <h1 class="txn-title">Payment details</h1>
      </div>
      <p class="txn-sub">Send the exact amount, then confirm.</p>

      <div class="txn-card">
        <div class="pay-warning">
          <span>⚠</span>
          <p>IMPORTANT: Send payment only to the account number shown below. Sending money to a different account can lose your funds.</p>
        </div>

        <div class="pay-details">
          <div class="pay-amount-row">
            <div>
              <span class="pay-label">Amount to pay</span>
              <div class="pay-amount">${formatMoney(amount)} <small>ETB</small></div>
            </div>
            <div class="pay-clock" id="pay-clock">
              <span id="pay-countdown">30:00</span>
              <small>Expiration time</small>
            </div>
          </div>

          <div class="pay-row pay-row-account">
            <span>Account number</span>
            <strong class="pay-account-value">
              <span id="pay-account-number">${escapeHtml(account.number)}</span>
              <button id="btn-copy-account" class="pay-copy" type="button">Copy</button>
            </strong>
          </div>
          <div class="pay-row">
            <span>Account name</span>
            <strong>${escapeHtml(account.name || '-')}</strong>
          </div>
          <div class="pay-row">
            <span>Payment method</span>
            <strong class="pay-method-inline">
              ${methodLogo(account.method, 'pay-method-logo-sm')}
              <span>${escapeHtml(methodTitle)}</span>
            </strong>
          </div>
        </div>

        <p class="txn-note" id="pay-expiry-note">${escapeHtml(note)}</p>

        <button id="btn-paid" class="btn txn-submit" type="button">✓ I've Paid</button>

        <div class="pay-footer">
          <button id="btn-cancel-deposit" class="pay-link danger" type="button">Cancel deposit</button>
          <button id="btn-dispute" class="pay-link warn" type="button">⚠ Raise a dispute</button>
        </div>
      </div>
    </div>
  `;

  const backToAmount = () => renderManualDeposit(container, ctx, 'amount');
  document.getElementById('btn-pay-back')?.addEventListener('click', backToAmount);
  document.getElementById('btn-cancel-deposit')?.addEventListener('click', backToAmount);
  document.getElementById('btn-dispute')?.addEventListener('click', () => {
    showToast('Tell support your transaction number.', 'info');
    openSupport();
  });

  document.getElementById('btn-copy-account')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(account.number);
      showToast('Account number copied.', 'success');
    } catch {
      showToast('Copy failed. Select the number and copy it.', 'error');
    }
  });

  document.getElementById('btn-paid')?.addEventListener('click', () => {
    renderManualDeposit(container, ctx, 'verify', { ...draft, phone: savedPhone });
  });

  // Countdown. It stops when the player leaves this screen.
  const expiresAt = draft.expiresAt;
  const tick = () => {
    const element = document.getElementById('pay-countdown');
    if (!element || !document.body.contains(element)) {
      if (manualTimer) clearInterval(manualTimer);
      manualTimer = null;
      return;
    }
    const left = Math.max(0, expiresAt - Date.now());
    const minutes = Math.floor(left / 60000);
    const seconds = Math.floor((left % 60000) / 1000);
    element.textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    if (left <= 0) {
      document.getElementById('pay-clock')?.classList.add('expired');
      const expiryNote = document.getElementById('pay-expiry-note');
      if (expiryNote && !expiryNote.dataset.updated) {
        expiryNote.dataset.updated = '1';
        expiryNote.textContent =
          'The time is up. If you already paid, send the transaction number. If not, start the deposit again.';
      }
    }
  };
  tick();
  manualTimer = setInterval(tick, 1000);
};

const renderVerifyStep = (container, ctx, draft) => {
  const { amount, account } = draft;
  const savedPhone = draft.phone || ctx.savedPhone || '';
  const methodTitle = METHOD_TITLES[account.method] || account.method;

  container.innerHTML = `
    <div class="txn-page">
      <div class="pay-head">
        <button id="btn-verify-back" class="pay-back" type="button" aria-label="Back">←</button>
        <h1 class="txn-title">Verify payment</h1>
      </div>
      <p class="txn-sub">Paste the payment message or upload a receipt screenshot. We check it and update your balance.</p>

      <div class="txn-card">
        <div class="verify-summary">
          <div>
            <span class="pay-label">Amount to verify</span>
            <div class="pay-amount">${formatMoney(amount)} <small>ETB</small></div>
          </div>
          <div class="verify-method">
            ${methodLogo(account.method)}
            <span>${escapeHtml(methodTitle)}</span>
          </div>
        </div>

        <label class="txn-field">
          <span>Phone number that paid</span>
          <input type="tel" id="verify-phone" placeholder="+251 911 234 567" inputmode="tel" value="${escapeHtml(
    savedPhone
  )}">
        </label>

        <div class="verify-tabs" role="tablist" aria-label="Receipt proof type">
          <button type="button" class="verify-tab active" data-verify-tab="sms" role="tab" aria-selected="true">SMS / Receipt</button>
          <button type="button" class="verify-tab" data-verify-tab="screenshot" role="tab" aria-selected="false">Screenshot</button>
        </div>

        <div class="verify-panel" data-verify-panel="sms">
          <label class="txn-field">
            <span>Transaction ID / payment message</span>
            <textarea id="verify-ref" rows="4" placeholder="Paste the SMS you received, or type the transaction number." autocomplete="off"></textarea>
          </label>
        </div>

        <div class="verify-panel" data-verify-panel="screenshot" hidden>
          <label class="shot-drop" id="shot-drop">
            <span class="shot-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>
            </span>
            <b>Tap to upload screenshot</b>
            <small>JPG, PNG (max 10MB)</small>
            <input type="file" id="verify-image" accept="image/jpeg,image/png,image/webp" hidden>
          </label>
          <div class="shot-preview" id="shot-preview" hidden>
            <img id="shot-preview-img" alt="Receipt screenshot preview">
            <button type="button" id="shot-remove">Remove</button>
          </div>
          <p class="shot-hint">ስክሪንሾት እንዴት ማግኘት ይቻላል?</p>
          <p class="shot-note">CBE፣ Telebirr ወይም BOA መተግበሪያ ውስጥ ያለውን የክፍያ ደረሰኝ ስክሪንሾት ያንሱ። መልዕክት ካልመጣም ይህን ዘዴ ይጠቀሙ።</p>
          <div class="shot-examples">
            <span class="shot-example"><i>✓</i> CBE</span>
            <span class="shot-example"><i>✓</i> Telebirr</span>
            <span class="shot-example"><i>✓</i> BOA</span>
          </div>
        </div>

        <p class="verify-error" id="verify-error" role="alert" hidden></p>

        <button id="btn-share-contact" class="btn txn-submit verify-contact" type="button">📱 የቴሌግራም መረጃዎን ያጋሩ</button>
        <button id="btn-submit-verify" class="btn txn-submit" type="button">Submit verification</button>
        <button id="btn-chat-agent" class="btn txn-submit verify-chat" type="button">Chat with agent</button>
      </div>
    </div>
  `;

  const showError = (message) => {
    const box = document.getElementById('verify-error');
    if (!box) return;
    box.textContent = message;
    box.hidden = false;
  };
  const clearError = () => {
    const box = document.getElementById('verify-error');
    if (box) box.hidden = true;
  };

  let proofTab = 'sms';
  let selectedImage = null;
  let previewUrl = null;

  const panels = container.querySelectorAll('[data-verify-panel]');
  container.querySelectorAll('[data-verify-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      proofTab = button.getAttribute('data-verify-tab') || 'sms';
      container.querySelectorAll('[data-verify-tab]').forEach((tab) => {
        const active = tab === button;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      panels.forEach((panel) => {
        panel.hidden = panel.getAttribute('data-verify-panel') !== proofTab;
      });
      clearError();
    });
  });

  const imageInput = document.getElementById('verify-image');
  const drop = document.getElementById('shot-drop');
  const preview = document.getElementById('shot-preview');
  const previewImg = document.getElementById('shot-preview-img');

  drop?.addEventListener('click', () => imageInput?.click());
  imageInput?.addEventListener('change', () => {
    const file = imageInput.files?.[0];
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) {
      return showError('Use a JPG, PNG, or WebP screenshot.');
    }
    if (file.size > 10 * 1024 * 1024) {
      return showError('The screenshot is larger than 10MB.');
    }
    clearError();
    selectedImage = file;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(file);
    if (previewImg) previewImg.src = previewUrl;
    if (preview) preview.hidden = false;
  });

  document.getElementById('shot-remove')?.addEventListener('click', () => {
    selectedImage = null;
    if (imageInput) imageInput.value = '';
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    if (preview) preview.hidden = true;
  });

  document.getElementById('btn-verify-back')?.addEventListener('click', () => {
    renderManualDeposit(container, ctx, 'pay', draft);
  });
  document.getElementById('btn-chat-agent')?.addEventListener('click', openSupport);

  // Ask Telegram to share the player's phone number with the bot. The bot
  // saves it, then we fill the field here.
  const shareContactBtn = document.getElementById('btn-share-contact');
  if (shareContactBtn) {
    const wa = window.Telegram?.WebApp;
    if (typeof wa?.requestContact !== 'function') {
      shareContactBtn.hidden = true;
    } else {
      shareContactBtn.addEventListener('click', () => {
        try {
          wa.requestContact((granted) => {
            if (granted) {
              showToast('የቴሌግራም መረጃዎን እናገኛለን።', 'success');
              setTimeout(async () => {
                try {
                  const user = await getUser();
                  const phone = document.getElementById('verify-phone');
                  if (phone && user?.phoneNumber) phone.value = user.phoneNumber;
                } catch {
                  // The bot still saves it for the next payment.
                }
              }, 2000);
            } else {
              showToast('ስልክ ቁጥርዎን ለማጋራት ፈቃድ ይስጡ።', 'info');
            }
          });
        } catch {
          showToast('የቴሌግራም መረጃ ማጋራት አልተቻለም።', 'error');
        }
      });
    }
  }

  document.getElementById('btn-submit-verify')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const phoneNumber = document.getElementById('verify-phone').value.trim();
    const proofText = document.getElementById('verify-ref').value.trim();

    clearError();
    if (phoneNumber.replace(/\D/g, '').length < 9) {
      return showError('Enter the phone number that made the payment.');
    }
    if (proofTab === 'sms' && proofText.length < 6) {
      return showError('Paste the payment message or type the transaction number.');
    }
    if (proofTab === 'screenshot' && !selectedImage) {
      return showError('Choose a receipt screenshot to continue.');
    }

    localStorage.setItem('txn_phone', phoneNumber);
    button.disabled = true;
    button.innerText = 'Checking your payment...';

    try {
      const result = await deposit(amount, phoneNumber, {
        proofText,
        payMethod: account.id,
        payNumber: account.number,
        ...(proofTab === 'screenshot' && selectedImage ? { image: selectedImage } : {})
      });
      if (result.txRef) localStorage.setItem('pending_deposit_tx', result.txRef);
      if (result.autoVerified && result.txRef) localStorage.removeItem('pending_deposit_tx');
      showToast(
        result.message || 'Payment sent for a check.',
        result.autoVerified ? 'success' : 'info'
      );
      setTimeout(() => renderDeposit(container), 900);
    } catch (error) {
      showError(errorMessage(error, 'We could not send the payment. Please try again.'));
      button.disabled = false;
      button.innerText = 'Submit verification';
    }
  });
};

export const renderDeposit = async (container) => {
  stopPendingWatch();
  const pendingTx = localStorage.getItem('pending_deposit_tx');
  let config = {};
  let user = null;

  const [configRes, userRes] = await Promise.allSettled([getConfig(), getUser()]);
  if (configRes.status === 'fulfilled' && configRes.value) config = configRes.value;
  if (userRes.status === 'fulfilled') user = userRes.value;

  // The phone number is saved after the first payment, so the user types it once.
  const savedPhone = user?.phoneNumber || localStorage.getItem('txn_phone') || '';

  const depMin = Number(config.depositMin ?? 10);
  const depMax = Number(config.depositMax ?? 10000);
  const dailyLimit = Number(config.depositDailyLimit ?? 0);
  // The super admin picks one payment mode for the whole site.
  const manualMode = config.paymentMode === 'MANUAL';

  if (manualMode) {
    renderManualDeposit(container, {
      accountList: Array.isArray(config.manualPaymentAccounts) ? config.manualPaymentAccounts : [],
      depMin,
      depMax,
      dailyLimit,
      manualNote: config.manualPaymentNote || '',
      pendingTx,
      savedPhone
    });
    return;
  }

  container.innerHTML = `
    <div class="txn-page">
      <h1 class="txn-title">Deposit</h1>
      <p class="txn-sub">Add funds with Telebirr or Chapa.</p>

      <div class="txn-card">
        <label class="txn-field">
          <span>Amount (ETB)</span>
          <input type="number" id="dep-amount" placeholder="100" min="${depMin}" max="${depMax}" inputmode="numeric">
        </label>

        <label class="txn-field">
          <span>Phone number</span>
          <input type="tel" id="dep-phone" placeholder="+251 911 234 567" inputmode="tel" value="${escapeHtml(savedPhone)}">
        </label>

        <button id="btn-deposit" class="btn txn-submit">Proceed to Pay</button>

        <div class="txn-guide">
          <p class="txn-guide-title">How to deposit</p>
          <ol>
            <li>Enter how much ETB you want to add.</li>
            <li>Enter the Telebirr phone number that will pay. We keep it for next time.</li>
            <li>Tap Proceed to Pay. The secure Chapa checkout opens.</li>
            <li>Finish the payment and come back here. Your balance updates by itself.</li>
          </ol>
        </div>
      </div>
    </div>
  `;

  if (pendingTx) watchPendingDeposit(container, pendingTx);

  document.getElementById('btn-deposit')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const amount = parseFloat(document.getElementById('dep-amount').value);
    const phoneNumber = document.getElementById('dep-phone').value.trim();

    if (!amount || amount < depMin) {
      return showToast(`Please enter at least ${formatMoney(depMin)} ETB.`, 'error');
    }
    if (amount > depMax) {
      return showToast(`The maximum single deposit is ${formatMoney(depMax)} ETB.`, 'error');
    }
    if (!phoneNumber) return showToast('Please enter your phone number.', 'error');

    localStorage.setItem('txn_phone', phoneNumber);
    button.disabled = true;
    button.innerText = 'Opening payment...';

    try {
      const result = await deposit(amount, phoneNumber);
      if (result.checkoutUrl) {
        if (result.txRef) localStorage.setItem('pending_deposit_tx', result.txRef);
        if (window.Telegram?.WebApp?.openLink) {
          window.Telegram.WebApp.openLink(result.checkoutUrl);
          showToast('After paying, come back to this app. Your balance updates by itself.', 'info');
        } else {
          window.location.href = result.checkoutUrl;
        }
      } else {
        showToast(result.message || `Successfully deposited ${amount} ETB`, 'success');
        document.getElementById('dep-amount').value = '';
        setTimeout(() => renderDeposit(container), 800);
      }
    } catch (error) {
      showToast(errorMessage(error, 'Deposit failed. Please try again.'), 'error');
    } finally {
      button.disabled = false;
      button.innerText = 'Proceed to Pay';
    }
  });
};

export const renderWithdraw = async (container) => {
  let config = {
    withdrawalFee: 20,
    withdrawalFeeMode: 'PERCENT',
    withdrawalFeePct: 2,
    withdrawalFeeMin: 10,
    withdrawalFeeMax: 100,
    minWithdrawal: 50,
    minGamesPlayed: 5,
    wagerMultiplier: 5
  };
  let user = null;
  let withdrawals = [];

  // One failing call must not hide the balance or the form.
  const [configRes, userRes, withdrawalsRes] = await Promise.allSettled([
    getConfig(),
    getUser(),
    getWithdrawals()
  ]);
  if (configRes.status === 'fulfilled' && configRes.value) config = { ...config, ...configRes.value };
  if (userRes.status === 'fulfilled') user = userRes.value;
  if (withdrawalsRes.status === 'fulfilled' && Array.isArray(withdrawalsRes.value)) withdrawals = withdrawalsRes.value;

  const withdrawableWinning = Number(user?.withdrawableWinning ?? user?.winningBalance ?? 0);
  const available = user ? Number(user.depositBalance || 0) + withdrawableWinning : 0;
  const pending = withdrawals.filter((item) => item.status === 'PENDING');
  const min = Number(config.minWithdrawal || 0);
  const minGames = config.minGamesPlayed ?? 5;
  const feeMode = config.withdrawalFeeMode === 'FLAT' ? 'FLAT' : 'PERCENT';
  const feePct = Number(config.withdrawalFeePct ?? 2);
  const feeMin = Number(config.withdrawalFeeMin ?? 0);
  const feeMax = Number(config.withdrawalFeeMax ?? 0);
  const flatFee = Number(config.withdrawalFee || 0);

  const calcFee = (amount) => {
    const value = Number(amount || 0);
    if (!value) return 0;
    if (feeMode === 'FLAT') return Math.min(value, flatFee);
    let fee = (value * feePct) / 100;
    fee = Math.max(feeMin, fee);
    if (feeMax > 0) fee = Math.min(feeMax, fee);
    return Math.min(value, Math.round(fee * 100) / 100);
  };

  const feeLabel =
    feeMode === 'FLAT'
      ? `Fee ${formatMoney(flatFee)}`
      : `Fee ${feePct}% (${formatMoney(feeMin)}–${formatMoney(feeMax)})`;
  // If the balance call failed, keep the form open: the server checks the balance.
  const canWithdraw = pending.length === 0 && (!user || available >= min);
  const savedPhone = user?.phoneNumber || localStorage.getItem('txn_phone') || '';

  container.innerHTML = `
    <div class="txn-page">
      <h1 class="txn-title">Withdraw</h1>
      <p class="txn-sub">Cash out to Telebirr.</p>

      <div class="txn-card">
        <div class="txn-balance">
          <span>Available</span>
          <strong>${formatMoney(available)} ETB</strong>
        </div>

        <div class="txn-chips">
          <span>Min ${formatMoney(min)}</span>
          <span>${feeLabel}</span>
          <span>${minGames} games</span>
        </div>

        ${pending.length > 0
      ? `<div class="txn-banner warn">
                 <span>${formatMoney(pending[0].amount)} ETB pending approval</span>
               </div>`
      : ''
    }
        ${user && Number(user.lockedWinning || 0) > 0
      ? `<div class="txn-banner info">
                 ${formatMoney(user.lockedWinning)} ETB of winnings is locked by the bonus play-through.
                 Wager ${formatMoney(user.rolloverRemaining)} ETB more to unlock it.
               </div>`
      : ''
    }
        ${!user
      ? `<div class="txn-banner info">Balance did not load. Pull down to refresh.</div>`
      : available < min && pending.length === 0
        ? `<div class="txn-banner info">You need at least ${formatMoney(min)} ETB to withdraw.</div>`
        : ''
    }

        <label class="txn-field">
          <span>Amount (ETB)</span>
          <input type="number" id="wd-amount" placeholder="${formatMoney(min)}" min="${min}" inputmode="numeric">
        </label>

        <div class="pay-quick" id="wd-quick">
          ${[100, 300, 500, 1000, 3000, 5000]
            .filter((value) => value >= min && (!user || value <= available))
            .map((value) => `<button type="button" data-amount="${value}">${value}</button>`)
            .join('')}
        </div>

        <label class="txn-field">
          <span>Telebirr phone</span>
          <input type="tel" id="wd-phone" placeholder="+251 911 234 567" inputmode="tel" value="${escapeHtml(savedPhone)}">
        </label>

        <label class="txn-field">
          <span>Account holder name</span>
          <input type="text" id="wd-name" placeholder="Name on the Telebirr account">
        </label>

        <div id="wd-summary" class="txn-note"></div>
        <button id="btn-withdraw" class="btn txn-submit" ${canWithdraw ? '' : 'disabled'}>Request Withdrawal</button>

        <div class="txn-guide">
          <p class="txn-guide-title">How to withdraw</p>
          <ol>
            <li>Enter the amount you want to cash out.</li>
            <li>Enter your Telebirr phone number. We keep it for next time.</li>
            <li>Enter the name on the Telebirr account.</li>
            <li>Tap Request Withdrawal. An admin sends the transfer. Your request shows as Pending until then.</li>
          </ol>
        </div>
      </div>
    </div>
  `;

  const amountInput = document.getElementById('wd-amount');
  const summary = document.getElementById('wd-summary');

  const updateSummary = () => {
    const amount = parseFloat(amountInput.value);
    if (!amount) {
      summary.textContent = '';
      return;
    }
    const fee = calcFee(amount);
    const net = Math.max(0, amount - fee);
    summary.textContent = `You will receive ${formatMoney(net)} ETB after the ${formatMoney(fee)} ETB fee.`;
  };

  const markWithdrawQuick = () => {
    document.querySelectorAll('#wd-quick button').forEach((item) => {
      item.classList.toggle('active', Number(item.dataset.amount) === Number(amountInput?.value));
    });
  };
  amountInput?.addEventListener('input', () => {
    updateSummary();
    markWithdrawQuick();
  });
  document.getElementById('wd-quick')?.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-amount]');
    if (!button || !amountInput) return;
    amountInput.value = button.dataset.amount;
    updateSummary();
    markWithdrawQuick();
  });

  document.getElementById('btn-withdraw')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const amount = parseFloat(amountInput.value);
    const phoneNumber = document.getElementById('wd-phone').value.trim();
    const fullName = document.getElementById('wd-name').value.trim();

    if (!amount || amount < min) {
      return showToast(`Minimum withdrawal is ${formatMoney(min)} ETB.`, 'error');
    }
    if (amount > available) {
      return showToast(
        Number(user?.lockedWinning || 0) > 0
          ? 'Some winnings are still locked by the bonus play-through.'
          : 'Insufficient withdrawable funds.',
        'error'
      );
    }
    if (amount <= calcFee(amount)) return showToast('Amount must be greater than the fee.', 'error');
    if (!phoneNumber) return showToast('Please enter your Telebirr phone number.', 'error');
    if (!fullName) return showToast('Please enter the account holder name.', 'error');

    localStorage.setItem('txn_phone', phoneNumber);
    button.disabled = true;
    button.innerText = 'Sending...';

    try {
      const result = await withdraw(amount, phoneNumber, fullName);
      showToast(
        `Request sent. You will receive ${formatMoney(result.finalAmount)} ETB after approval.`,
        'success'
      );
      setTimeout(() => renderWithdraw(container), 800);
    } catch (error) {
      showToast(errorMessage(error, 'Withdrawal failed. Please try again.'), 'error');
      button.disabled = false;
      button.innerText = 'Request Withdrawal';
    }
  });
};

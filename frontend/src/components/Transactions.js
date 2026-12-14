import { deposit, withdraw, verifyDeposit, getConfig, getUser, getWithdrawals, errorMessage } from '../api.js';
import { showToast, escapeHtml } from '../utils.js';

const formatMoney = (value) => Number(value || 0).toFixed(2);

export const renderDeposit = async (container) => {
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
  const manualPhone = config.manualPaymentPhone || '';
  const manualName = config.manualPaymentName || '';
  const manualNote = config.manualPaymentNote || '';

  container.innerHTML = `
    <div class="txn-page">
      <h1 class="txn-title">Deposit</h1>
      <p class="txn-sub">${
        manualMode ? 'Pay by Telebirr, then send the transaction number for a check.' : 'Add funds with Telebirr or Chapa.'
      }</p>

      <div class="txn-card">
        ${
          pendingTx
            ? `<div class="txn-banner warn">
                 <span>Payment pending</span>
                 <button id="btn-verify-pending" class="txn-banner-btn">Verify</button>
               </div>`
            : ''
        }

        ${
          manualMode
            ? `<div class="txn-balance" style="align-items: flex-start; flex-direction: column; gap: 6px;">
                 <span>Step 1 — Pay this Telebirr number</span>
                 <strong>${escapeHtml(manualPhone || 'Ask support for the number')}</strong>
                 ${manualName ? `<span>${escapeHtml(manualName)}</span>` : ''}
               </div>
               <p class="txn-note">${escapeHtml(
                 manualNote || 'Send the exact amount. Then write the transaction number below.'
               )}</p>`
            : ''
        }

        <div class="txn-chips">
          <span>Min ${formatMoney(depMin)}</span>
          <span>Max ${formatMoney(depMax)}</span>
          ${dailyLimit > 0 ? `<span>Daily ${formatMoney(dailyLimit)}</span>` : ''}
        </div>

        <label class="txn-field">
          <span>Amount (ETB)</span>
          <input type="number" id="dep-amount" placeholder="100" min="${depMin}" max="${depMax}" inputmode="numeric">
        </label>

        <label class="txn-field">
          <span>Phone number</span>
          <input type="tel" id="dep-phone" placeholder="+251 911 234 567" inputmode="tel" value="${escapeHtml(savedPhone)}">
        </label>

        ${
          manualMode
            ? `<label class="txn-field">
                 <span>Transaction number</span>
                 <input type="text" id="dep-proof-ref" placeholder="From your Telebirr message" autocomplete="off">
               </label>
               <label class="txn-field">
                 <span>Receipt link (optional)</span>
                 <input type="url" id="dep-proof-url" placeholder="https://...">
               </label>`
            : ''
        }

        <button id="btn-deposit" class="btn txn-submit">${
          manualMode ? 'Submit for verification' : 'Proceed to Pay'
        }</button>

        <div class="txn-guide">
          <p class="txn-guide-title">How to deposit</p>
          ${
            manualMode
              ? `<ol>
                   <li>Send the amount to the Telebirr number above.</li>
                   <li>Copy the transaction number from your Telebirr message.</li>
                   <li>Enter your phone number, the transaction number and the receipt link.</li>
                   <li>Tap Submit for verification. An admin checks it, then your balance goes up.</li>
                 </ol>`
              : `<ol>
                   <li>Enter how much ETB you want to add.</li>
                   <li>Enter the Telebirr phone number that will pay. We keep it for next time.</li>
                   <li>Tap Proceed to Pay. The secure Chapa checkout opens.</li>
                   <li>Finish the payment and come back here. Your balance updates by itself. If it does not, tap Verify.${
                     dailyLimit > 0 ? ` The daily deposit limit is ${formatMoney(dailyLimit)} ETB.` : ''
                   }</li>
                 </ol>`
          }
        </div>
      </div>
    </div>
  `;

  if (pendingTx) {
    document.getElementById('btn-verify-pending')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.innerText = '...';
      try {
        const result = await verifyDeposit(pendingTx);
        if (result.success) {
          showToast(result.message || 'Payment verified!', 'success');
          localStorage.removeItem('pending_deposit_tx');
          setTimeout(() => renderDeposit(container), 800);
        } else {
          // A terminal FAILED payment should not keep showing as pending.
          if (result.status === 'FAILED') localStorage.removeItem('pending_deposit_tx');
          showToast(result.message || 'This payment did not complete.', 'error');
          setTimeout(() => renderDeposit(container), 800);
        }
      } catch (error) {
        showToast(errorMessage(error, 'Payment has not completed yet.'), 'error');
        button.disabled = false;
        button.innerText = 'Verify';
      }
    });
  }

  document.getElementById('btn-deposit')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const amount = parseFloat(document.getElementById('dep-amount').value);
    const phoneNumber = document.getElementById('dep-phone').value.trim();
    const proofRef = document.getElementById('dep-proof-ref')?.value.trim() || '';
    const proofUrl = document.getElementById('dep-proof-url')?.value.trim() || '';

    if (!amount || amount < depMin) {
      return showToast(`Please enter at least ${formatMoney(depMin)} ETB.`, 'error');
    }
    if (amount > depMax) {
      return showToast(`The maximum single deposit is ${formatMoney(depMax)} ETB.`, 'error');
    }
    if (!phoneNumber) return showToast('Please enter your phone number.', 'error');
    if (manualMode && !manualPhone) {
      return showToast('Manual payment is not set up yet. Please try later.', 'error');
    }
    if (manualMode && proofRef.replace(/[^A-Za-z0-9]/g, '').length < 6) {
      return showToast('Enter the transaction number from your Telebirr message.', 'error');
    }

    localStorage.setItem('txn_phone', phoneNumber);
    button.disabled = true;
    button.innerText = manualMode ? 'Sending...' : 'Opening payment...';

    try {
      const result = await deposit(amount, phoneNumber, manualMode ? { proofRef, proofUrl } : {});
      if (result.manual) {
        if (result.txRef) localStorage.setItem('pending_deposit_tx', result.txRef);
        showToast(result.message || 'Payment sent for a check.', 'success');
        setTimeout(() => renderDeposit(container), 800);
      } else if (result.checkoutUrl) {
        if (result.txRef) localStorage.setItem('pending_deposit_tx', result.txRef);
        if (window.Telegram?.WebApp?.openLink) {
          window.Telegram.WebApp.openLink(result.checkoutUrl);
          showToast('After paying, come back and tap Verify.', 'info');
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
      button.innerText = manualMode ? 'Submit for verification' : 'Proceed to Pay';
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

        ${
          pending.length > 0
            ? `<div class="txn-banner warn">
                 <span>${formatMoney(pending[0].amount)} ETB pending approval</span>
               </div>`
            : ''
        }
        ${
          user && Number(user.lockedWinning || 0) > 0
            ? `<div class="txn-banner info">
                 ${formatMoney(user.lockedWinning)} ETB of winnings is locked by the bonus play-through.
                 Wager ${formatMoney(user.rolloverRemaining)} ETB more to unlock it.
               </div>`
            : ''
        }
        ${
          !user
            ? `<div class="txn-banner info">Balance did not load. Pull down to refresh.</div>`
            : available < min && pending.length === 0
              ? `<div class="txn-banner info">You need at least ${formatMoney(min)} ETB to withdraw.</div>`
              : ''
        }

        <label class="txn-field">
          <span>Amount (ETB)</span>
          <input type="number" id="wd-amount" placeholder="${formatMoney(min)}" min="${min}" inputmode="numeric">
        </label>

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

  amountInput?.addEventListener('input', updateSummary);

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

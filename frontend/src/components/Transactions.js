import { deposit, withdraw, verifyDeposit, getConfig, getUser, getWithdrawals, errorMessage } from '../api.js';
import { showToast } from '../utils.js';

const formatMoney = (value) => Number(value || 0).toFixed(2);

export const renderDeposit = async (container) => {
  const pendingTx = localStorage.getItem('pending_deposit_tx');
  let config = {};

  try {
    config = await getConfig();
  } catch {
    // Defaults are fine for the form.
  }

  container.innerHTML = `
    <h1>Deposit</h1>
    <div class="glass wallet-card" style="text-align: left;">
      <p style="margin-bottom: 20px; color: var(--text-muted);">Add funds to your account via Telebirr or Chapa.</p>

      ${
        pendingTx
          ? `<div style="background: rgba(255,165,0,0.2); border: 1px solid orange; padding: 15px; border-radius: 12px; margin-bottom: 20px; text-align: center;">
               <p style="color: orange; font-weight: bold; margin-bottom: 10px;">You have a pending deposit.</p>
               <button id="btn-verify-pending" class="btn" style="background: orange; width: 100%;">Verify Payment Now</button>
             </div>`
          : ''
      }

      <div class="input-group">
        <label>Amount (ETB)</label>
        <input type="number" id="dep-amount" class="input-field" placeholder="100" min="10" inputmode="numeric">
      </div>

      <div class="input-group">
        <label>Phone Number</label>
        <input type="tel" id="dep-phone" class="input-field" placeholder="+251 911 234 567" inputmode="tel">
      </div>

      <button id="btn-deposit" class="btn">Proceed to Pay</button>
      <p style="margin-top: 12px; font-size: 0.8rem; color: var(--text-muted);">Minimum deposit: 10 ETB. You will be redirected to the secure Chapa checkout.</p>
    </div>
  `;

  if (pendingTx) {
    document.getElementById('btn-verify-pending')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.innerText = 'Verifying...';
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
        button.innerText = 'Verify Payment Now';
      }
    });
  }

  document.getElementById('btn-deposit')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const amount = parseFloat(document.getElementById('dep-amount').value);
    const phoneNumber = document.getElementById('dep-phone').value.trim();

    if (!amount || amount < 10) return showToast('Please enter a valid amount (minimum 10 ETB).', 'error');
    if (!phoneNumber) return showToast('Please enter your phone number.', 'error');

    button.disabled = true;
    button.innerText = 'Processing...';

    try {
      const result = await deposit(amount, phoneNumber);
      if (result.checkoutUrl) {
        if (result.txRef) localStorage.setItem('pending_deposit_tx', result.txRef);
        if (window.Telegram?.WebApp?.openLink) {
          window.Telegram.WebApp.openLink(result.checkoutUrl);
          showToast('After paying, return to Telegram and tap "Verify Payment Now".', 'info');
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
  let config = { withdrawalFee: 20, minWithdrawal: 50, minGamesPlayed: 5 };
  let user = null;
  let withdrawals = [];

  try {
    [config, user, withdrawals] = await Promise.all([getConfig(), getUser(), getWithdrawals()]);
  } catch {
    // Render with defaults; the server is still the source of truth.
  }

  const available = user ? user.depositBalance + user.winningBalance : 0;
  const pending = withdrawals.filter((item) => item.status === 'PENDING');

  container.innerHTML = `
    <h1>Withdraw</h1>
    <div class="glass wallet-card" style="text-align: left;">
      <p style="margin-bottom: 15px; color: var(--text-muted);">
        Withdraw to Telebirr. Minimum ${formatMoney(config.minWithdrawal)} ETB, fee ${formatMoney(config.withdrawalFee)} ETB,
        and at least ${config.minGamesPlayed} finished games.
      </p>

      <div class="balance-row" style="margin-bottom: 15px;">
        <span>Withdrawable</span>
        <strong>${formatMoney(available)} ETB</strong>
      </div>

      ${
        pending.length > 0
          ? `<div style="background: rgba(255,165,0,0.15); border: 1px solid orange; padding: 12px; border-radius: 12px; margin-bottom: 15px;">
               <strong style="color: orange;">Pending request</strong>
               <div style="font-size: 0.9rem; margin-top: 5px;">${formatMoney(pending[0].amount)} ETB — waiting for admin approval</div>
             </div>`
          : ''
      }

      <div class="input-group">
        <label>Amount (ETB)</label>
        <input type="number" id="wd-amount" class="input-field" placeholder="${formatMoney(config.minWithdrawal)}" min="${config.minWithdrawal}" inputmode="numeric">
      </div>

      <div class="input-group">
        <label>Telebirr Phone</label>
        <input type="tel" id="wd-phone" class="input-field" placeholder="+251 911 234 567" inputmode="tel">
      </div>

      <div class="input-group">
        <label>Account Holder Name</label>
        <input type="text" id="wd-name" class="input-field" placeholder="Full name on the Telebirr account">
      </div>

      <div id="wd-summary" style="margin-bottom: 15px; font-size: 0.9rem; color: var(--text-muted);"></div>
      <button id="btn-withdraw" class="btn" ${pending.length > 0 ? 'disabled' : ''}>Request Withdrawal</button>
      <p style="margin-top: 12px; font-size: 0.8rem; color: var(--text-muted);">Your request is held as pending until an admin confirms the Telebirr transfer.</p>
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
    const net = Math.max(0, amount - config.withdrawalFee);
    summary.textContent = `You will receive ${formatMoney(net)} ETB after the ${formatMoney(config.withdrawalFee)} ETB fee.`;
  };

  amountInput?.addEventListener('input', updateSummary);

  document.getElementById('btn-withdraw')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const amount = parseFloat(amountInput.value);
    const phoneNumber = document.getElementById('wd-phone').value.trim();
    const fullName = document.getElementById('wd-name').value.trim();

    if (!amount || amount < config.minWithdrawal) {
      return showToast(`Minimum withdrawal is ${formatMoney(config.minWithdrawal)} ETB.`, 'error');
    }
    if (amount > available) return showToast('Insufficient withdrawable funds.', 'error');
    if (amount <= config.withdrawalFee) return showToast('Amount must be greater than the fee.', 'error');
    if (!phoneNumber) return showToast('Please enter your Telebirr phone number.', 'error');
    if (!fullName) return showToast('Please enter the account holder name.', 'error');

    button.disabled = true;
    button.innerText = 'Submitting...';

    try {
      const result = await withdraw(amount, phoneNumber, fullName);
      showToast(
        `Withdrawal request submitted. You will receive ${formatMoney(result.finalAmount)} ETB after approval.`,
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

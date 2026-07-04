import { deposit, withdraw } from '../api.js';
import { showToast } from '../utils.js';

export const renderDeposit = (container) => {
  const pendingTx = localStorage.getItem('pending_deposit_tx');
  
  container.innerHTML = `
    <h1>Deposit</h1>
    <div class="glass wallet-card" style="text-align: left;">
      <p style="margin-bottom: 20px; color: var(--text-muted);">Add funds to your account via Telebirr or Chapa.</p>
      
      ${pendingTx ? `
        <div style="background: rgba(255,165,0,0.2); border: 1px solid orange; padding: 15px; border-radius: 12px; margin-bottom: 20px; text-align: center;">
          <p style="color: orange; font-weight: bold; margin-bottom: 10px;">You have a pending deposit.</p>
          <button id="btn-verify-pending" class="btn" style="background: orange; width: 100%;">Verify Payment Now</button>
        </div>
      ` : ''}

      <div class="input-group">
        <label>Amount (ETB)</label>
        <input type="number" id="dep-amount" class="input-field" placeholder="100" min="10">
      </div>
      
      <div class="input-group">
        <label>Phone Number</label>
        <input type="tel" id="dep-phone" class="input-field" placeholder="+251 911 234 567">
      </div>
      
      <button id="btn-deposit" class="btn">Proceed to Pay</button>
    </div>
  `;

  if (pendingTx) {
    document.getElementById('btn-verify-pending').addEventListener('click', async () => {
      const btn = document.getElementById('btn-verify-pending');
      btn.disabled = true;
      btn.innerText = 'Verifying...';
      try {
        const { verifyDeposit } = await import('../api.js');
        const res = await verifyDeposit(pendingTx);
        showToast(res.message || 'Payment verified!', 'success');
        localStorage.removeItem('pending_deposit_tx');
        setTimeout(() => renderDeposit(container), 1000);
      } catch (e) {
        showToast(e.response?.data?.error || 'Payment not completed yet.', 'error');
        btn.disabled = false;
        btn.innerText = 'Verify Payment Now';
      }
    });
  }

  document.getElementById('btn-deposit').addEventListener('click', async () => {
    const amount = parseFloat(document.getElementById('dep-amount').value);
    if (!amount || amount <= 0) return showToast('Please enter a valid amount', 'error');

    const btn = document.getElementById('btn-deposit');
    btn.disabled = true;
    btn.innerText = 'Processing...';

    try {
      const phoneNumber = document.getElementById('dep-phone').value;
      const res = await deposit(amount, phoneNumber);
      
      if (res.checkoutUrl) {
        if (res.txRef) localStorage.setItem('pending_deposit_tx', res.txRef);
        
        if (window.Telegram?.WebApp?.openLink) {
          window.Telegram.WebApp.openLink(res.checkoutUrl);
        } else {
          window.location.href = res.checkoutUrl;
        }
      } else {
        showToast(res.message || `Successfully deposited ${amount} ETB`, 'success');
      }
      document.getElementById('dep-amount').value = '';
    } catch (e) {
      showToast('Deposit failed', 'error');
    } finally {
      btn.disabled = false;
      btn.innerText = 'Proceed to Pay';
    }
  });
};

export const renderWithdraw = (container) => {
  container.innerHTML = `
    <h1>Withdraw</h1>
    <div class="glass wallet-card" style="text-align: left;">
      <p style="margin-bottom: 20px; color: var(--text-muted);">Withdraw your winnings to Telebirr. Note: Minimum 50 ETB & 5 games played.</p>
      
      <div class="input-group">
        <label>Amount (ETB)</label>
        <input type="number" id="wd-amount" class="input-field" placeholder="50" min="50">
      </div>
      
      <div class="input-group">
        <label>Telebirr Phone</label>
        <input type="tel" id="wd-phone" class="input-field" placeholder="+251 911 234 567">
      </div>
      
      <button id="btn-withdraw" class="btn">Request Withdrawal</button>
    </div>
  `;

  document.getElementById('btn-withdraw').addEventListener('click', async () => {
    const amount = parseFloat(document.getElementById('wd-amount').value);
    if (!amount || amount < 50) return showToast('Minimum withdrawal is 50 ETB', 'error');

    const btn = document.getElementById('btn-withdraw');
    btn.disabled = true;
    btn.innerText = 'Processing...';

    try {
      const res = await withdraw(amount);
      showToast(`Successfully withdrew ${res.finalAmount} ETB (Fee: 20 ETB)`, 'success');
      document.getElementById('wd-amount').value = '';
    } catch (e) {
      showToast(e.response?.data?.error || 'Withdrawal failed', 'error');
    } finally {
      btn.disabled = false;
      btn.innerText = 'Request Withdrawal';
    }
  });
};

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkReceipt, extractReference } = require('../dist/services/receiptVerifier.js');

const telebirrAccount = {
  id: 'telebirr-1',
  method: 'TELEBIRR',
  number: '0933980707',
  name: 'Relax Bingo',
  enabled: true
};

const today = new Date();
const dateText = `${String(today.getUTCDate()).padStart(2, '0')}-${String(
  today.getUTCMonth() + 1
).padStart(2, '0')}-${today.getUTCFullYear()}`;

function telebirrReceipt({ amount = '100.00 Birr', account = '0933980707', name = 'Relax Bingo' } = {}) {
  return `
    <table>
      <tr><td>Settled Amount</td><td>Payment date</td></tr>
      <tr><td>${amount}</td><td>${dateText} 10:00</td></tr>
    </table>
    <table><tr><td>Transaction status</td><td>Completed</td></tr></table>
    <div id="paid_reference_number">${account} ${name}</div>
  `;
}

async function checkTelebirr(html) {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(html, { status: 200 });
  try {
    return await checkReceipt(telebirrAccount, 'ABC1234567', 100);
  } finally {
    global.fetch = originalFetch;
  }
}

test('extracts receipt IDs from supported payment links and text', () => {
  assert.equal(
    extractReference('TELEBIRR', 'Receipt: https://transactioninfo.ethiotelecom.et/receipt/ABC1234567'),
    'ABC1234567'
  );
  assert.equal(
    extractReference('CBE', 'https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/ABCDEFGHIJKL-12345678'),
    'ABCDEFGHIJKL-12345678'
  );
  assert.equal(
    extractReference('BOA', 'https://cs.bankofabyssinia.com/slip/?trx=FT12345ABCDE12345'),
    'FT12345ABCDE12345'
  );
  assert.equal(extractReference('TELEBIRR', 'hello there'), null);
});

test('only automatically verifies a complete matching Telebirr receipt', async () => {
  const result = await checkTelebirr(telebirrReceipt());
  assert.equal(result.outcome, 'VERIFIED');
});

test('keeps receipts with missing destination or payment date in manual review', async () => {
  const missingAccount = await checkTelebirr(telebirrReceipt({ account: '', name: '' }));
  assert.equal(missingAccount.outcome, 'UNVERIFIABLE');

  const missingDate = await checkTelebirr(
    telebirrReceipt().replace(new RegExp(`${dateText} 10:00`), '')
  );
  assert.equal(missingDate.outcome, 'UNVERIFIABLE');
});

test('keeps masked destinations in manual review rather than auto-crediting', async () => {
  const result = await checkTelebirr(telebirrReceipt({ account: '1****0707' }));
  assert.equal(result.outcome, 'UNVERIFIABLE');
});

test('rejects a receipt with the wrong amount', async () => {
  const result = await checkTelebirr(telebirrReceipt({ amount: '99.00 Birr' }));
  assert.equal(result.outcome, 'FAILED');
});

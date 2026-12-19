// Receipt verifier tests. These run against the compiled output so they cover
// the same code the server uses.
//
//   npm test

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { parseTelebirrHtml, parseQbirrTryHtml } = require('../dist/services/receipt/telebirr');
const { parseBoaBody } = require('../dist/services/receipt/boa');
const { parseCbeJsonBody, parseCbePdfText } = require('../dist/services/receipt/cbe');
const { evaluateReceipt, evaluateScreenshot, numberMatches, nameMatches } = require('../dist/services/receipt/verify');
const { receiptQrReference } = require('../dist/services/receipt/qrcode');
const { extractReference } = require('../dist/services/receipt/reference');
const { parseOcrText } = require('../dist/services/receipt/ocr');
const { parseDatedText } = require('../dist/services/receipt/date');
const { relayUrlFor, receiptCandidateUrls, receiptCandidateList, normalizeForwardProxy } = require('../dist/services/receipt/http');

const TELEBIRR_ACCOUNT = {
  id: 'telebirr-test',
  method: 'TELEBIRR',
  number: '0978787960',
  name: 'Tahir Adem',
  enabled: true
};

const BOA_ACCOUNT = {
  id: 'boa-test',
  method: 'BOA',
  number: '179679148',
  name: 'Tahir Adem',
  enabled: true
};

const CBE_ACCOUNT = {
  id: 'cbe-test',
  method: 'CBE',
  number: '1000552561205',
  name: 'Tahir Adem',
  enabled: true
};

const NOW = new Date('2026-12-13T13:00:00Z'); // 8 minutes after the receipt

function telebirrReceipt(overrides = {}) {
  return {
    provider: 'TELEBIRR',
    reference: 'DLD9IIV6W9',
    amount: 50,
    status: 'Completed',
    account: '2519****7960',
    name: 'Tahir Adem',
    payerPhone: '2519****2568',
    paidAt: new Date('2026-12-13T12:51:59Z'),
    rawDate: '13-12-2026 15:51:59',
    ...overrides
  };
}

function validTelebirrHtml() {
  return `
    <html><body>
      <table><tbody>
        <tr><td>Payer Name</td><td>Test Payer</td></tr>
        <tr><td>Payer telebirr no.</td><td>2519****2568</td></tr>
        <tr><td>Credited Party name</td><td>Tahir Adem</td></tr>
        <tr><td>Credited party account no</td><td>2519****7960</td></tr>
        <tr><td>transaction status</td><td>Completed</td></tr>
      </tbody></table>
      <table><tbody>
        <tr>
          <td>Invoice No.</td><td>Payment date</td><td>Settled Amount</td>
        </tr>
        <tr>
          <td>DLD9IIV6W9</td><td>13-12-2026 15:51:59</td><td>50 Birr</td>
        </tr>
      </tbody></table>
    </body></html>
  `;
}

test('Telebirr parser reads the live label/value and header/value layout', () => {
  const result = parseTelebirrHtml(validTelebirrHtml());
  assert.equal(result.kind, 'parsed');
  const receipt = result.receipt;
  assert.equal(receipt.reference, 'DLD9IIV6W9');
  assert.equal(receipt.amount, 50);
  assert.equal(receipt.status, 'Completed');
  assert.equal(receipt.account, '2519****7960');
  assert.equal(receipt.name, 'Tahir Adem');
  assert.equal(receipt.payerPhone, '2519****2568');
  assert.equal(receipt.paidAt.toISOString(), '2026-12-13T12:51:59.000Z');
});

test('Telebirr parser marks "This request is not correct" as invalid', () => {
  const result = parseTelebirrHtml('<html><body><div>This request is not correct</div></body></html>');
  assert.equal(result.kind, 'invalid');
});

test('BOA parser marks an invalid reference body as invalid', () => {
  const result = parseBoaBody({
    body: [{ 'Tel.': '+251****51', "Payer's Name": 'Invalid reference number' }]
  });
  assert.equal(result.kind, 'invalid');
});

test('BOA parser reads a valid slip', () => {
  const result = parseBoaBody({
    body: [
      {
        'Tel.': '+251****51',
        "Payer's Name": 'Test Payer',
        'Transferred Amount': '50.00',
        "Receiver's Name": 'Tahir Adem',
        "Receiver's Account": '1******148',
        'Transaction Date': '13/12/2026 15:51:59',
        'Transaction ID': 'FT253183LQF089873510'
      }
    ]
  });
  assert.equal(result.kind, 'parsed');
  assert.equal(result.receipt.amount, 50);
  assert.equal(result.receipt.account, '1******148');
  assert.equal(result.receipt.name, 'Tahir Adem');
  assert.equal(result.receipt.paidAt.toISOString(), '2026-12-13T12:51:59.000Z');
});

test('CBE mobile JSON keeps the full decimal amount', () => {
  const result = parseCbeJsonBody({
    debitAmount: '50.50',
    creditAccountNo: '1000552561205',
    creditAccountHolder: 'Tahir Adem',
    dateTimes: ['2026-12-13T15:51:59'],
    transactionReference: 'FT25292FRPWD-89873710'
  });
  assert.equal(result.kind, 'parsed');
  assert.equal(result.receipt.amount, 50.5);
  assert.equal(result.receipt.account, '1000552561205');
  assert.equal(result.receipt.paidAt.toISOString(), '2026-12-13T12:51:59.000Z');
});

test('CBE PDF text extracts amount, receiver, account and date', () => {
  const result = parseCbePdfText(`
    Commercial Bank of Ethiopia
    Transferred Amount 50.00 ETB
    Payment Date & Time 12/13/2026 15:51:59
    Receiver TAHIR ADEM Account 1******205
  `);
  assert.equal(result.kind, 'parsed');
  assert.equal(result.receipt.amount, 50);
  assert.equal(result.receipt.account, '1******205');
  assert.equal(result.receipt.name, 'TAHIR ADEM');
  assert.equal(result.receipt.paidAt.toISOString(), '2026-12-13T12:51:59.000Z');
});

test('numberMatches handles full, masked and international numbers', () => {
  assert.equal(numberMatches('0978787960', '2519****7960'), true);
  assert.equal(numberMatches('0978787960', '0978787960'), true);
  assert.equal(numberMatches('0978787960', '251978787960'), true);
  assert.equal(numberMatches('0978787960', '2519****3151'), false);
  assert.equal(numberMatches('179679148', '1******148'), true);
  assert.equal(numberMatches('179679148', '1******999'), false);
});

test('nameMatches allows extra names but not a different person', () => {
  assert.equal(nameMatches('Tahir Adem', 'TAHIR ADEM'), true);
  assert.equal(nameMatches('Tahir Adem', 'Tahir Adem Yalew'), true);
  assert.equal(nameMatches('Tahir Adem', 'Aleyu Desie Yesuf'), false);
});

test('a matching Telebirr receipt verifies', () => {
  const check = evaluateReceipt(TELEBIRR_ACCOUNT, 50, telebirrReceipt(), 'DLD9IIV6W9', {
    payerPhone: '0912342568',
    maxAgeMinutes: 1440,
    now: NOW
  });
  assert.equal(check.outcome, 'VERIFIED');
});

test('a receipt with more than the typed amount verifies', () => {
  const check = evaluateReceipt(TELEBIRR_ACCOUNT, 10, telebirrReceipt(), 'DLD9IIV6W9', {
    payerPhone: '0912342568',
    maxAgeMinutes: 1440,
    now: NOW
  });
  assert.equal(check.outcome, 'VERIFIED');
  assert.equal(check.receipt.amount, 50);
});

test('a receipt with less than the typed amount is rejected', () => {
  const check = evaluateReceipt(TELEBIRR_ACCOUNT, 100, telebirrReceipt(), 'DLD9IIV6W9', {
    payerPhone: '0912342568',
    maxAgeMinutes: 1440,
    now: NOW
  });
  assert.equal(check.outcome, 'FAILED');
  assert.match(check.reason, /amount/i);
});

test('wrong receiver account is rejected', () => {
  const check = evaluateReceipt(TELEBIRR_ACCOUNT, 50, telebirrReceipt({ account: '2519****3151' }), 'DLD9IIV6W9', {
    payerPhone: '0912342568',
    maxAgeMinutes: 1440,
    now: NOW
  });
  assert.equal(check.outcome, 'FAILED');
  assert.match(check.reason, /different account/i);
});

test('wrong receiver name is rejected', () => {
  const check = evaluateReceipt(TELEBIRR_ACCOUNT, 50, telebirrReceipt({ name: 'Aleyu Desie Yesuf' }), 'DLD9IIV6W9', {
    payerPhone: '0912342568',
    maxAgeMinutes: 1440,
    now: NOW
  });
  assert.equal(check.outcome, 'FAILED');
  assert.match(check.reason, /holder name/i);
});

test('a different payer phone is rejected', () => {
  const check = evaluateReceipt(TELEBIRR_ACCOUNT, 50, telebirrReceipt(), 'DLD9IIV6W9', {
    payerPhone: '0911111111',
    maxAgeMinutes: 1440,
    now: NOW
  });
  assert.equal(check.outcome, 'FAILED');
  assert.match(check.reason, /different phone/i);
});

test('a stale receipt is rejected by the configured window', () => {
  const check = evaluateReceipt(TELEBIRR_ACCOUNT, 50, telebirrReceipt(), 'DLD9IIV6W9', {
    payerPhone: '0912342568',
    maxAgeMinutes: 30,
    now: new Date('2026-12-13T14:00:00Z')
  });
  assert.equal(check.outcome, 'FAILED');
  assert.match(check.reason, /older than/i);
});

test('a future receipt is rejected', () => {
  const check = evaluateReceipt(TELEBIRR_ACCOUNT, 50, telebirrReceipt(), 'DLD9IIV6W9', {
    payerPhone: '0912342568',
    maxAgeMinutes: 1440,
    now: new Date('2026-12-12T13:00:00Z')
  });
  assert.equal(check.outcome, 'FAILED');
  assert.match(check.reason, /future/i);
});

test('a receipt for another transaction number is rejected', () => {
  const check = evaluateReceipt(TELEBIRR_ACCOUNT, 50, telebirrReceipt(), 'CJP9OSP9WZ', {
    payerPhone: '0912342568',
    maxAgeMinutes: 1440,
    now: NOW
  });
  assert.equal(check.outcome, 'FAILED');
  assert.match(check.reason, /different transaction/i);
});

test('missing amount, status, receiver and date all fail', () => {
  for (const override of [
    { amount: null },
    { status: 'Pending' },
    { account: null },
    { name: null },
    { paidAt: null }
  ]) {
    const check = evaluateReceipt(TELEBIRR_ACCOUNT, 50, telebirrReceipt(override), 'DLD9IIV6W9', {
      payerPhone: '0912342568',
      maxAgeMinutes: 1440,
      now: NOW
    });
    assert.equal(check.outcome, 'FAILED', `expected FAILED for ${JSON.stringify(override)}`);
  }
});

test('a receipt without payer details skips only the payer check', () => {
  const check = evaluateReceipt(
    TELEBIRR_ACCOUNT,
    50,
    telebirrReceipt({ payerPhone: null }),
    'DLD9IIV6W9',
    { payerPhone: '0912342568', maxAgeMinutes: 1440, now: NOW }
  );
  assert.equal(check.outcome, 'VERIFIED');
});

test('an unconfigured holder name goes to review, not to a rejection', () => {
  const check = evaluateReceipt(
    { ...TELEBIRR_ACCOUNT, name: '' },
    50,
    telebirrReceipt(),
    'DLD9IIV6W9',
    { payerPhone: '0912342568', maxAgeMinutes: 1440, now: NOW }
  );
  assert.equal(check.outcome, 'UNVERIFIABLE');
});

test('a CBE PDF without a readable date goes to review', () => {
  const receipt = {
    provider: 'CBE',
    reference: null,
    amount: 50,
    status: null,
    account: '1******205',
    name: 'Tahir Adem',
    payerPhone: null,
    paidAt: null,
    rawDate: null,
    fields: { text: 'Transferred Amount 50.00 ETB' }
  };
  const check = evaluateReceipt(CBE_ACCOUNT, 50, receipt, 'FT25292FRPWD89873710', {
    maxAgeMinutes: 1440,
    now: NOW
  });
  assert.equal(check.outcome, 'UNVERIFIABLE');
});

test('BOA and CBE receipts pass the same rules', () => {
  const boa = evaluateReceipt(
    BOA_ACCOUNT,
    50,
    {
      provider: 'BOA',
      reference: 'FT253183LQF089873510',
      amount: 50,
      status: null,
      account: '1******148',
      name: 'Tahir Adem',
      payerPhone: null,
      paidAt: new Date('2026-12-13T12:51:59Z'),
      rawDate: '13/12/2026 15:51:59'
    },
    'FT253183LQF089873510',
    { maxAgeMinutes: 1440, now: NOW }
  );
  assert.equal(boa.outcome, 'VERIFIED');

  const cbe = evaluateReceipt(
    CBE_ACCOUNT,
    50,
    {
      provider: 'CBE',
      reference: 'FT25292FRPWD-89873710',
      amount: 50,
      status: null,
      account: '1000552561205',
      name: 'Tahir Adem',
      payerPhone: null,
      paidAt: new Date('2026-12-13T12:51:59Z'),
      rawDate: '2026-12-13T15:51:59'
    },
    'FT25292FRPWD-89873710',
    { maxAgeMinutes: 1440, now: NOW }
  );
  assert.equal(cbe.outcome, 'VERIFIED');
});

test('a CBE branch reference with & matches the receipt printed with -', () => {
  const cbe = evaluateReceipt(
    CBE_ACCOUNT,
    50,
    {
      provider: 'CBE',
      reference: 'FT25292FRPWD-89873710',
      amount: 50,
      status: null,
      account: '1000552561205',
      name: 'Tahir Adem',
      payerPhone: null,
      paidAt: new Date('2026-12-13T12:51:59Z'),
      rawDate: '2026-12-13T15:51:59'
    },
    'FT25292FRPWD&89873710',
    { maxAgeMinutes: 1440, now: NOW }
  );
  assert.equal(cbe.outcome, 'VERIFIED');
});

test('CBE v2 mobile receipt JSON is parsed', () => {
  const result = parseCbeJsonBody({
    id: 'FT26350RB821',
    debitAccountNo: '1********1205',
    debitAmount: '300.00',
    creditAccountNo: '1********6763',
    dateTimes: ['2026-12-16T11:11:00Z'],
    creditAccountHolder: 'Alemtsehay Guade Nega',
    debitAccountHolder: 'Tahir Adem Muhammed',
    status: 'COMPLETED'
  });
  assert.equal(result.kind, 'parsed');
  assert.equal(result.receipt.amount, 300);
  assert.equal(result.receipt.status, 'COMPLETED');
  assert.equal(result.receipt.account, '1********6763');
  assert.equal(result.receipt.name, 'Alemtsehay Guade Nega');
  assert.equal(result.receipt.payerName, 'Tahir Adem Muhammed');
  assert.equal(result.receipt.reference, 'FT26350RB821');
});

test('configured Telebirr proxy is used first and the direct link stays as fallback', () => {
  const target = 'https://transactioninfo.ethiotelecom.et/receipt/DLD9IIV6W9';
  const candidates = receiptCandidateUrls(target, 'https://relay.example.com/?url={url}');
  assert.equal(candidates[0], `https://relay.example.com/?url=${encodeURIComponent(target)}`);
  assert.equal(candidates[candidates.length - 1], target);
});

test('a Bright Data forward proxy is sent to the receipt page through that proxy', () => {
  const target = 'https://transactioninfo.ethiotelecom.et/receipt/DLJ5RY4J8D';
  const proxy = 'http://brd-customer-c123-zone-resi-country-et:secret@brd.superproxy.io:44445';
  assert.equal(normalizeForwardProxy(proxy), proxy);
  assert.equal(normalizeForwardProxy('https://relay.example.com/?url={url}'), null);
  assert.equal(normalizeForwardProxy('https://relay.example.com'), null);
  assert.equal(
    normalizeForwardProxy('brd.superproxy.io:44445:brd-customer-c123-zone-resi-country-et:secret'),
    proxy
  );
  const candidates = receiptCandidateList(target, proxy);
  assert.deepEqual(candidates[0], { url: target, proxy });
  assert.deepEqual(candidates[candidates.length - 1], { url: target });
});

test('a proxy template without a placeholder gets ?url= appended', () => {
  const target = 'https://transactioninfo.ethiotelecom.et/receipt/DLD9IIV6W9';
  assert.equal(
    relayUrlFor(target, 'https://relay.example.com'),
    `https://relay.example.com?url=${encodeURIComponent(target)}`
  );
  assert.equal(
    relayUrlFor(target, 'https://relay.example.com/relay?key=abc'),
    `https://relay.example.com/relay?key=abc&url=${encodeURIComponent(target)}`
  );
});

test('reference extraction accepts links and SMS text for every method', () => {
  assert.equal(
    extractReference('TELEBIRR', 'https://transactioninfo.ethiotelecom.et/receipt/DLD9IIV6W9'),
    'DLD9IIV6W9'
  );
  assert.equal(
    extractReference('CBE', 'https://apps.cbe.com.et:100/BranchReceipt/FT25292FRPWD&89873710'),
    'FT25292FRPWD&89873710'
  );
  assert.equal(
    extractReference('CBE', 'https://apps.cbe.com.et:100/?id=FT25292FRPWD89873710'),
    'FT25292FRPWD89873710'
  );
  assert.equal(
    extractReference('CBE', 'https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/FT25292FRPWD-89873710'),
    'FT25292FRPWD-89873710'
  );
  // The token is case-sensitive: letter O and digit 0 are different tokens.
  assert.equal(
    extractReference('CBE', 'https://mbreciept.cbe.com.et/v2-hfHCxOLMXiOc6wVTbVFe'),
    'v2-hfHCxOLMXiOc6wVTbVFe'
  );
  assert.equal(
    extractReference('BOA', 'https://cs.bankofabyssinia.com/api/onlineSlip/getDetails/?trx=FT253183LQF089873510'),
    'FT253183LQF089873510'
  );
  assert.equal(
    extractReference('TELEBIRR', 'Payment done. Transaction number DLD9IIV6W9. Thank you.'),
    'DLD9IIV6W9'
  );
});

test('OCR reads a Telebirr screenshot and the same strict rules apply', () => {
  const text = `
    Transaction receipt
    Completed
    +300.00 ETB
    Invoice No. DLD9IIV6W9
    Payment date 13-12-2026 15:51:59
    Credited Party name Tahir Adem
    Credited party account no 2519****7960
    Payer telebirr no 2519****2568
  `;
  const receipt = parseOcrText(text, 'TELEBIRR', 'DLD9IIV6W9');
  assert.ok(receipt, 'expected OCR fields to be extracted');
  assert.equal(receipt.reference, 'DLD9IIV6W9');
  assert.equal(receipt.amount, 300);
  assert.equal(receipt.status, 'Completed');
  assert.equal(receipt.account, '2519****7960');
  assert.equal(receipt.name, 'Tahir Adem');
  assert.equal(receipt.payerPhone, '2519****2568');
  assert.equal(receipt.paidAt.toISOString(), '2026-12-13T12:51:59.000Z');

  const check = evaluateReceipt(TELEBIRR_ACCOUNT, 300, receipt, 'DLD9IIV6W9', {
    payerPhone: '0912342568',
    maxAgeMinutes: 1440,
    now: new Date('2026-12-13T13:00:00Z')
  });
  assert.equal(check.outcome, 'VERIFIED');
});

test('OCR reads CBE mobile screenshot dates and receiver details', () => {
  const text = `
    Transaction Detail
    Completed
    +300.00 ETB
    Date & Time 01-Jan-26 10:00 AM
    Transaction ID FTDEMO0000001
    Receiver Tahir Adem
    Receiver Account 1******205
  `;
  const receipt = parseOcrText(text, 'CBE', 'v2-DEMO00000000000001');
  assert.ok(receipt);
  assert.equal(receipt.amount, 300);
  assert.equal(receipt.account, '1******205');
  assert.equal(receipt.name, 'Tahir Adem');
  assert.equal(receipt.paidAt.toISOString(), '2026-01-01T07:00:00.000Z');
});

test('OCR returns nothing when an image has no readable receipt fields', () => {
  assert.equal(parseOcrText('  \n ', 'TELEBIRR', ''), null);
});

test('parseDatedText accepts month names and two-digit years', () => {
  const date = parseDatedText('01-Jan-26 10:00 AM');
  assert.equal(date && date.toISOString(), '2026-01-01T07:00:00.000Z');
});

test('parseDatedText accepts "Dec 19, 2026 08:33 AM" (CBE app screenshot)', () => {
  const date = parseDatedText('for Tahir Adem Muhammed ETB-1205 on Dec 19, 2026 08:33 AM with transaction ID: FT26353WV136');
  assert.equal(date && date.toISOString(), '2026-12-19T05:33:00.000Z');
});

const CBE_APP_OCR_TEXT = `
  Thank you
  Success
  Transaction Completed Successfully!
  Transaction Summary
  ETB 10.00 has been debited from Hamza
  Adem Mehammed ETB-9544 for Tahir
  Adem Muhammed ETB-1205 on Dec 19,
  2026 08:33 AM with transaction ID:
  FT26353WV136. Reason: MB Transfer
  Total Amount Debited: ETB10.00 with
  Service Charge of ETB0.00, VAT (15%) of
  0.0 and Disaster Recovery (5%) of ETB0.00.
  Commercial Bank of Ethiopia
`;

test('OCR reads a CBE app receipt paragraph (no account number printed)', () => {
  const receipt = parseOcrText(CBE_APP_OCR_TEXT, 'CBE', '');
  assert.ok(receipt, 'expected the CBE app receipt to be parsed');
  assert.equal(receipt.amount, 10);
  assert.equal(receipt.status, 'Completed');
  assert.equal(receipt.name, 'Tahir Adem Muhammed');
  assert.equal(receipt.payerName, 'Hamza Adem Mehammed');
  assert.equal(receipt.account, null, 'the app does not print the receiver account');
  assert.equal(receipt.reference, 'FT26353WV136');
  assert.equal(receipt.paidAt && receipt.paidAt.toISOString(), '2026-12-19T05:33:00.000Z');

  // A screenshot may omit the account: the receiver name is checked instead.
  const check = evaluateReceipt(CBE_ACCOUNT, 10, receipt, receipt.reference, {
    fromScreenshot: true,
    maxAgeMinutes: 1440,
    now: new Date('2026-12-19T06:00:00Z')
  });
  assert.equal(check.outcome, 'VERIFIED');
  assert.equal(check.amount, 10);
  assert.equal(check.name, 'Tahir Adem Muhammed');
});

test('a bank receipt that omits the account is still rejected', () => {
  const receipt = parseOcrText(CBE_APP_OCR_TEXT, 'CBE', '');
  const check = evaluateReceipt(CBE_ACCOUNT, 10, receipt, receipt.reference, {
    maxAgeMinutes: 1440,
    now: new Date('2026-12-19T06:00:00Z')
  });
  assert.equal(check.outcome, 'FAILED');
  assert.match(check.reason, /receiving account/i);
});

test('a screenshot for another receiver or with unreadable receiver goes to review, not credit', () => {
  const receipt = parseOcrText(CBE_APP_OCR_TEXT, 'CBE', '');

  const otherPerson = evaluateReceipt(
    { ...CBE_ACCOUNT, name: 'Someone Else' },
    10,
    receipt,
    receipt.reference,
    { fromScreenshot: true, maxAgeMinutes: 1440, now: new Date('2026-12-19T06:00:00Z') }
  );
  assert.equal(otherPerson.outcome, 'FAILED');
  assert.match(otherPerson.reason, /holder name/i);

  const noName = evaluateReceipt(
    CBE_ACCOUNT,
    10,
    { ...receipt, name: null },
    receipt.reference,
    { fromScreenshot: true, maxAgeMinutes: 1440, now: new Date('2026-12-19T06:00:00Z') }
  );
  assert.equal(noName.outcome, 'UNVERIFIABLE');
});

test('a screenshot for an older payment is rejected by the receipt age window', () => {
  const receipt = parseOcrText(CBE_APP_OCR_TEXT, 'CBE', '');
  const check = evaluateReceipt(CBE_ACCOUNT, 10, receipt, receipt.reference, {
    fromScreenshot: true,
    maxAgeMinutes: 30,
    now: new Date('2026-12-19T08:00:00Z')
  });
  assert.equal(check.outcome, 'FAILED');
  assert.match(check.reason, /older than/i);
});

test('a screenshot with a smaller amount than typed is rejected', () => {
  const receipt = parseOcrText(CBE_APP_OCR_TEXT, 'CBE', '');
  const check = evaluateReceipt(CBE_ACCOUNT, 50, receipt, receipt.reference, {
    fromScreenshot: true,
    maxAgeMinutes: 1440,
    now: new Date('2026-12-19T06:00:00Z')
  });
  assert.equal(check.outcome, 'FAILED');
  assert.match(check.reason, /10\.00 ETB/);
});

function cbeBankReceipt(overrides = {}) {
  return {
    provider: 'CBE',
    reference: 'FT26353WV136',
    amount: 10,
    status: 'COMPLETED',
    account: '1********1205',
    name: 'Tahir Adem Muhammed',
    payerName: 'Hamza Adem Mehammed',
    payerPhone: null,
    paidAt: new Date('2026-12-19T05:33:00.000Z'),
    rawDate: '2026-12-19T05:33:00Z',
    fields: { id: 'FT26353WV136' },
    ...overrides
  };
}

const CBE_QR = 'https://mbreciept.cbe.com.et/v2-hfHCxOMUjVFdKDWySOhB';
const SCREENSHOT_OPTIONS = { maxAgeMinutes: 1440, now: new Date('2026-12-19T06:00:00Z') };

test('receipt QR links are only accepted from the provider domains', () => {
  assert.equal(receiptQrReference('CBE', CBE_QR), 'v2-hfHCxOMUjVFdKDWySOhB');
  assert.equal(receiptQrReference('CBE', 'https://evil.example/v2-hfHCxOMUjVFdKDWySOhB'), null);
  assert.equal(
    receiptQrReference('BOA', 'https://cs.bankofabyssinia.com/api/onlineSlip/getDetails/?trx=FT253183LQF089873510'),
    'FT253183LQF089873510'
  );
  assert.equal(
    receiptQrReference('TELEBIRR', 'https://transactioninfo.ethiotelecom.et/receipt/DLD9IIV6W9'),
    'DLD9IIV6W9'
  );
  assert.equal(receiptQrReference('CBE', 'not a link'), null);
});

test('an OCR-only screenshot is sent to admin review, never credited automatically', async () => {
  let bankCalled = false;
  const check = await evaluateScreenshot(
    CBE_ACCOUNT,
    10,
    '',
    { text: CBE_APP_OCR_TEXT, qrPayloads: [] },
    SCREENSHOT_OPTIONS,
    async () => {
      bankCalled = true;
      return { kind: 'unreadable', reason: 'should not be called' };
    }
  );
  assert.equal(bankCalled, false);
  assert.equal(check.outcome, 'UNVERIFIABLE');
  assert.equal(check.source, 'screenshot');
  assert.match(check.reason, /admin/i);
  // The OCR fields are still kept so the admin has something to read.
  assert.equal(check.amount, 10);
  assert.equal(check.name, 'Tahir Adem Muhammed');
});

test('a CBE screenshot with a bank-confirmed QR code verifies', async () => {
  let asked = null;
  const check = await evaluateScreenshot(
    CBE_ACCOUNT,
    10,
    '',
    { text: CBE_APP_OCR_TEXT, qrPayloads: [CBE_QR] },
    SCREENSHOT_OPTIONS,
    async (method, reference) => {
      asked = { method, reference };
      return { kind: 'parsed', receipt: cbeBankReceipt() };
    }
  );
  assert.deepEqual(asked, { method: 'CBE', reference: 'v2-hfHCxOMUjVFdKDWySOhB' });
  assert.equal(check.outcome, 'VERIFIED');
  assert.equal(check.source, 'qr');
  assert.equal(check.amount, 10);
  assert.equal(check.reference, 'FT26353WV136');
  // The OCR text is still kept for the audit trail.
  assert.match(check.receipt.fields.text, /Transaction Completed Successfully/);
});

test('a screenshot whose QR code the bank rejects is failed', async () => {
  const check = await evaluateScreenshot(
    CBE_ACCOUNT,
    10,
    '',
    { text: CBE_APP_OCR_TEXT, qrPayloads: ['https://mbreciept.cbe.com.et/v2-FORGEDtoken123456'] },
    SCREENSHOT_OPTIONS,
    async () => ({ kind: 'invalid', reason: 'Could not find this CBE receipt.' })
  );
  assert.equal(check.outcome, 'FAILED');
  assert.equal(check.source, 'qr');
});

test('the bank receipt behind the QR code is what counts, not the text in the screenshot', async () => {
  const otherPerson = await evaluateScreenshot(
    CBE_ACCOUNT,
    10,
    '',
    { text: CBE_APP_OCR_TEXT, qrPayloads: [CBE_QR] },
    SCREENSHOT_OPTIONS,
    async () => ({ kind: 'parsed', receipt: cbeBankReceipt({ name: 'Someone Else' }) })
  );
  assert.equal(otherPerson.outcome, 'FAILED');
  assert.match(otherPerson.reason, /holder name/i);

  // The screenshot text says ETB 10.00, but the player typed 100: the QR
  // receipt is for 10, so it is rejected.
  const smaller = await evaluateScreenshot(
    CBE_ACCOUNT,
    100,
    '',
    { text: CBE_APP_OCR_TEXT, qrPayloads: [CBE_QR] },
    SCREENSHOT_OPTIONS,
    async () => ({ kind: 'parsed', receipt: cbeBankReceipt() })
  );
  assert.equal(smaller.outcome, 'FAILED');
  assert.match(smaller.reason, /10\.00 ETB/);
});

test('a screenshot QR code the bank cannot check stays pending for admin review', async () => {
  const check = await evaluateScreenshot(
    CBE_ACCOUNT,
    10,
    '',
    { text: CBE_APP_OCR_TEXT, qrPayloads: [CBE_QR] },
    SCREENSHOT_OPTIONS,
    async () => ({ kind: 'unreadable', reason: 'The CBE receipt could not be reached' })
  );
  assert.equal(check.outcome, 'UNVERIFIABLE');
  assert.equal(check.source, 'screenshot');
  assert.match(check.reason, /admin/i);
});

const TELEBIRR_APP_OCR_TEXT = `
  Download Share
  Successful
  -11.00 (ETB)
  Transaction Time: 2026/12/19 12:06:13
  Transaction Type: Transfer Money
  Transaction To: Tahir
  Transaction Number: DLJ8RX774K
  Service Fee: -1.00 ETB
  QR Code
`;

test('OCR reads the Telebirr app receipt layout (first name, signed amount, Transaction Time)', () => {
  const receipt = parseOcrText(TELEBIRR_APP_OCR_TEXT, 'TELEBIRR', '');
  assert.ok(receipt, 'expected the Telebirr app receipt to be parsed');
  assert.equal(receipt.amount, 11);
  assert.equal(receipt.status, 'Completed');
  assert.equal(receipt.name, 'Tahir');
  assert.equal(receipt.account, null, 'the app does not print the receiver account');
  assert.equal(receipt.reference, 'DLJ8RX774K');
  assert.equal(receipt.paidAt && receipt.paidAt.toISOString(), '2026-12-19T09:06:13.000Z');

  // Telebirr prints only the first name. For a screenshot that is a clear
  // match for "Tahir Adem" when the rest matches.
  const check = evaluateReceipt(TELEBIRR_ACCOUNT, 10, receipt, 'DLJ8RX774K', {
    fromScreenshot: true,
    maxAgeMinutes: 1440,
    now: new Date('2026-12-19T09:30:00Z')
  });
  assert.equal(check.outcome, 'VERIFIED');

  // A different first name is still a mismatch.
  const other = evaluateReceipt(TELEBIRR_ACCOUNT, 10, { ...receipt, name: 'Someone' }, 'DLJ8RX774K', {
    fromScreenshot: true,
    maxAgeMinutes: 1440,
    now: new Date('2026-12-19T09:30:00Z')
  });
  assert.equal(other.outcome, 'FAILED');
  assert.match(other.reason, /holder name/i);
});

test('qbirr try reply verifies extra middle names with the normal name rule', () => {
  const html = `
    <div>✓ Verified — the bank confirms this receipt</div>
    <div>Payer on the receipt: <b>Hamza Adem Mehammed</b></div>
    <div>Amount on the receipt: <b>ETB 10</b></div>
  `;
  const ok = parseQbirrTryHtml(html, 'DLJ5RY4J8D', { expectedName: 'Tahir Adem', expectedAmount: 10 });
  assert.equal(ok.kind, 'parsed');
  assert.equal(ok.receipt.amount, 10);
  assert.equal(ok.receipt.name, 'Tahir Adem');
  assert.equal(ok.receipt.payerName, 'Hamza Adem Mehammed');
  assert.equal(ok.receipt.status, 'Completed');

  const mismatch = `
    <div>✗ Not verified</div>
    <div>Payer on the receipt: <b>Hamza Adem Mehammed</b></div>
    <div>Amount on the receipt: <b>ETB 10</b></div>
    <div>Receiver mismatch: receipt has &quot;Tahir Adem Muhammed&quot;, expected &quot;Tahir Adem&quot;</div>
    <div>RECEIVER_MISMATCH</div>
  `;
  const parsed = parseQbirrTryHtml(mismatch, 'DLJ5RY4J8D', {
    expectedName: 'Tahir Adem',
    expectedAmount: 10,
    expectedAccount: TELEBIRR_ACCOUNT.number
  });
  assert.equal(parsed.kind, 'parsed');
  assert.equal(parsed.receipt.name, 'Tahir Adem Muhammed');
  const check = evaluateReceipt(TELEBIRR_ACCOUNT, 10, parsed.receipt, 'DLJ5RY4J8D', {
    maxAgeMinutes: 1440
  });
  assert.equal(check.outcome, 'VERIFIED');

  const notFound = parseQbirrTryHtml('<div>✗ Not verified</div><div>Receipt not found</div>', 'DLJ5RY4J8D', {});
  assert.equal(notFound.kind, 'invalid');
});

test('a bank receipt with a short name still fails the strict name check', () => {
  const check = evaluateReceipt(
    TELEBIRR_ACCOUNT,
    10,
    telebirrReceipt({ amount: 11, name: 'Tahir', account: '2519****7960', paidAt: new Date('2026-12-19T09:06:13Z'), reference: 'DLJ8RX774K' }),
    'DLJ8RX774K',
    { maxAgeMinutes: 1440, now: new Date('2026-12-19T09:30:00Z') }
  );
  assert.equal(check.outcome, 'FAILED');
  assert.match(check.reason, /holder name/i);
});

test('an OCR-only screenshot that clearly does not match is still rejected', async () => {
  const check = await evaluateScreenshot(
    CBE_ACCOUNT,
    50,
    '',
    { text: CBE_APP_OCR_TEXT, qrPayloads: [] },
    SCREENSHOT_OPTIONS
  );
  assert.equal(check.outcome, 'FAILED');
  assert.match(check.reason, /10\.00 ETB/);
});

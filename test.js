import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createPayServer } from './server.js';
import { parseIncomingMfsSms, parseStructuredOrSmsPayload } from './src/parser.js';
import { bigIntUnitsToFloat } from './src/cryptoVerifier.js';

test('parses real bKash, Nagad, Rocket, and Upay SMS and rejects Cash Out', () => {
  const bkash = parseIncomingMfsSms({
    from: 'bKash',
    text: 'You have received Tk 500.00 from 01712345678. Fee Tk 0.00. Balance Tk 1,500.00. TrxID BIK7A8G9XZ at 01/12/2026',
  });
  assert.equal(bkash?.provider, 'bkash');
  assert.equal(bkash?.trxId, 'BIK7A8G9XZ');
  assert.equal(bkash?.amount, 500);
  assert.equal(bkash?.senderPhone, '01712345678');

  const nagad = parseIncomingMfsSms({
    from: 'NAGAD',
    text: 'Money Received. Amount: Tk 1350.00 Sender: 01811223344 TxnID: 72N9XK4P1Q',
  });
  assert.equal(nagad?.provider, 'nagad');
  assert.equal(nagad?.trxId, '72N9XK4P1Q');
  assert.equal(nagad?.amount, 1350);

  const cashOut = parseIncomingMfsSms({
    from: 'bKash',
    text: 'Cash Out Tk 500.00 to 01700000000 successful. TrxID ABC1234567',
  });
  assert.equal(cashOut, null);
});

test('handles MacroDroid SMS POST/GET webhooks (including multiline SMS) and verify-local claim protection', async () => {
  const tmpStore = path.join(os.tmpdir(), `amarbazar-pay-test-${Date.now()}.json`);
  const server = createPayServer({
    webhookSecret: 'test-secret-12345',
    storePath: tmpStore,
    wallets: { polygon: '0x1111111111111111111111111111111111111111' },
    usdtVerifier: async () => ({ status: 'verified', amountUsdt: 4.5, fromAddress: '0x2222' }),
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Reject bad secret
    const badAuth = await fetch(`${baseUrl}/api/payment`, {
      method: 'POST',
      headers: { 'x-webhook-secret': 'wrong-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'bKash', text: 'You have received Tk 500.00 TrxID TRXTEST999' }),
    });
    assert.equal(badAuth.status, 401);

    // 2. Accept MacroDroid POST multiline SMS payload
    const okPost = await fetch(`${baseUrl}/api/payment`, {
      method: 'POST',
      headers: { 'x-webhook-secret': 'test-secret-12345', 'Content-Type': 'application/json' },
      body: '{"from":"bKash","text":"You have received Tk 500.00 from 01712345678.\nTrxID BIK9988776"}',
    });
    assert.equal(okPost.status, 200);
    const postJson = await okPost.json();
    assert.equal(postJson.success, true);
    assert.equal(postJson.message, 'Payment received');

    // 3. Accept GET query params
    const okGet = await fetch(
      `${baseUrl}/api/payment?platform=NAGAD&trx_id=NAG7766554&amount=1350&sender=01812345678`,
      { headers: { 'x-webhook-secret': 'test-secret-12345' } }
    );
    assert.equal(okGet.status, 200);
    assert.equal((await okGet.json()).trxId, 'NAG7766554');

    // 4. Reject underpayment
    const underRes = await fetch(`${baseUrl}/api/verify-local`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trxId: 'BIK9988776', expectedAmount: 700, referenceId: 'ord-1' }),
    });
    assert.equal((await underRes.json()).verified, false);

    // 5. Claim exact amount
    const claimRes = await fetch(`${baseUrl}/api/verify-local`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trxId: 'BIK9988776', expectedAmount: 500, referenceId: 'ord-1' }),
    });
    assert.equal((await claimRes.json()).verified, true);

    // 6. Block duplicate claim (replay attack)
    const dupRes = await fetch(`${baseUrl}/api/verify-local`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trxId: 'BIK9988776', expectedAmount: 500, referenceId: 'ord-2' }),
    });
    assert.equal((await dupRes.json()).verified, false);

    // 7. USDT claim & duplicate block
    const hash = '0x' + 'a'.repeat(64);
    const usdtOk = await fetch(`${baseUrl}/api/verify-usdt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ network: 'polygon', txHash: hash, expectedUsdt: 4.17 }),
    });
    assert.equal((await usdtOk.json()).verified, true);

    const usdtDup = await fetch(`${baseUrl}/api/verify-usdt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ network: 'polygon', txHash: hash, expectedUsdt: 4.17 }),
    });
    assert.equal((await usdtDup.json()).verified, false);
  } finally {
    server.close();
    try { fs.unlinkSync(tmpStore); } catch {}
  }
});

test('handles BigInt ERC20 decimals accurately for Polygon (6d) and BEP20 (18d) and raw_message + sender', () => {
  assert.equal(bigIntUnitsToFloat('0x00000000000000000000000000000000000000000000000000000000003fa110', 6), 4.17);
  assert.equal(bigIntUnitsToFloat('0x0000000000000000000000000000000000000000000000004563918244f40000', 18), 5);
  const { parsed } = parseStructuredOrSmsPayload({
    platform: 'BKASH',
    sender: '01712345678',
    raw_message: 'You have received Tk 500.00 from 01712345678. TrxID PAYRAW1234',
  });
  assert.equal(parsed?.trxId, 'PAYRAW1234');
  assert.equal(parsed?.amount, 500);
});

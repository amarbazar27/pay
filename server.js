import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  normalizeBdPhone,
  normalizeTrxId,
  parseStructuredOrSmsPayload,
} from './src/parser.js';
import {
  normalizeTxHash,
  verifyOnChainUsdtTransfer,
} from './src/cryptoVerifier.js';

function loadDotEnvIfPresent(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (k && !(k in process.env)) {
      process.env[k] = v;
    }
  }
}

function safeSecretEqual(a, b) {
  const s1 = String(a || '').trim();
  const s2 = String(b || '').trim();
  if (!s1 || !s2) return false;
  const h1 = crypto.createHash('sha256').update(s1).digest();
  const h2 = crypto.createHash('sha256').update(s2).digest();
  return crypto.timingSafeEqual(h1, h2);
}

function createJsonStore(filePath) {
  let state = { smsLogs: {}, cryptoLogs: {} };
  if (filePath && fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        state = {
          smsLogs: parsed.smsLogs || {},
          cryptoLogs: parsed.cryptoLogs || {},
        };
      }
    } catch {
      // Ignore corrupt read and preserve clean fallback state
    }
  }

  function persist() {
    if (!filePath) return;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  }

  return {
    getSms: (trxId) => state.smsLogs[trxId] || null,
    putSms: (trxId, entry) => {
      if (state.smsLogs[trxId]) return state.smsLogs[trxId];
      state.smsLogs[trxId] = entry;
      persist();
      return entry;
    },
    claimSms: (trxId, claimMeta) => {
      const existing = state.smsLogs[trxId];
      if (!existing || existing.claimed) return null;
      existing.claimed = true;
      existing.claimedBy = claimMeta;
      existing.claimedAt = new Date().toISOString();
      persist();
      return existing;
    },
    getCrypto: (txKey) => state.cryptoLogs[txKey] || null,
    claimCrypto: (txKey, entry) => {
      if (state.cryptoLogs[txKey]) return null;
      state.cryptoLogs[txKey] = entry;
      persist();
      return entry;
    },
  };
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1024 * 64) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!raw) return {};
  if (contentType.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw).entries());
  }
  try {
    return JSON.parse(raw);
  } catch {
    try {
      return JSON.parse(raw.replace(/\r?\n/g, ' ').replace(/[\x00-\x1F]/g, ' '));
    } catch {
      const fromMatch = raw.match(/"(?:from|sender|number)"\s*:\s*"([^"]*)"/i);
      const textMatch = raw.match(/"(?:text|message|raw_message|body|msg)"\s*:\s*"([\s\S]*)"\s*\}$/i);
      if (fromMatch || textMatch) {
        return {
          from: fromMatch ? fromMatch[1] : '',
          text: textMatch ? textMatch[1].replace(/\r?\n/g, ' ') : '',
        };
      }
      return Object.fromEntries(new URLSearchParams(raw).entries());
    }
  }
}

export function createPayServer(options = {}) {
  const webhookSecret = String(options.webhookSecret ?? process.env.WEBHOOK_SECRET ?? '').trim();
  const relayUrl = String(options.relayUrl ?? process.env.RELAY_WEBHOOK_URL ?? '').trim();
  const relaySecret = String(options.relaySecret ?? process.env.RELAY_SECRET ?? '').trim();
  const storePath = options.storePath ?? path.resolve(process.cwd(), 'data', 'payments.json');
  const wallets = options.wallets ?? {
    polygon: String(process.env.USDT_POLYGON_ADDRESS || '').trim(),
    bep20: String(process.env.USDT_BEP20_ADDRESS || '').trim(),
    arbitrum: String(process.env.USDT_ARBITRUM_ADDRESS || '').trim(),
    trc20: String(process.env.USDT_TRC20_ADDRESS || '').trim(),
  };
  const usdtVerifier = options.usdtVerifier || verifyOnChainUsdtTransfer;
  const store = createJsonStore(storePath);

  async function relayToUpstream(rawObj) {
    if (!relayUrl) return;
    try {
      await fetch(relayUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-secret': relaySecret || webhookSecret,
          Authorization: relaySecret || webhookSecret,
        },
        body: JSON.stringify(rawObj),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // Local store already recorded the payment safely
    }
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;

      if (pathname === '/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, service: 'amarbazar-pay' });
      }

      if ((pathname === '/api/payment' || pathname === '/webhook') && (req.method === 'POST' || req.method === 'GET')) {
        const rawObj = req.method === 'POST'
          ? await readBody(req)
          : Object.fromEntries(url.searchParams.entries());

        const headerSecret = String(
          req.headers['x-webhook-secret'] ||
          req.headers.authorization?.replace(/^Bearer\s+/i, '') ||
          rawObj.secret ||
          url.searchParams.get('secret') ||
          ''
        ).trim();

        if (!webhookSecret || !safeSecretEqual(headerSecret, webhookSecret)) {
          return sendJson(res, 401, { success: false, message: 'Unauthorized' });
        }

        const { parsed, hasContent } = parseStructuredOrSmsPayload(rawObj);
        if (!hasContent) {
          return sendJson(res, 400, { success: false, message: 'Missing SMS text or structured fields' });
        }
        if (!parsed) {
          return sendJson(res, 200, { success: true, ignored: true, message: 'Payment received (ignored non-payment SMS)' });
        }

        const existing = store.getSms(parsed.trxId);
        if (!existing) {
          store.putSms(parsed.trxId, {
            ...parsed,
            claimed: false,
            receivedAt: new Date().toISOString(),
          });
        }

        void relayToUpstream(rawObj);

        return sendJson(res, 200, {
          success: true,
          message: 'Payment received',
          provider: parsed.provider,
          trxId: parsed.trxId,
          amount: parsed.amount,
          duplicate: Boolean(existing),
        });
      }

      if (pathname === '/api/verify-local' && req.method === 'POST') {
        const body = await readBody(req);
        const trxId = normalizeTrxId(body.trxId || body.transactionId || '');
        const expectedAmount = Number(body.expectedAmount ?? body.amount);
        const senderFilter = normalizeBdPhone(body.senderNumber || '');
        const referenceId = String(body.referenceId || body.orderId || 'verify').trim();

        if (!trxId || trxId.length < 6) {
          return sendJson(res, 400, { verified: false, status: 'denied', message: 'Invalid TrxID' });
        }
        if (!Number.isFinite(expectedAmount) || expectedAmount <= 0) {
          return sendJson(res, 400, { verified: false, status: 'denied', message: 'Invalid expectedAmount' });
        }

        const sms = store.getSms(trxId);
        if (!sms) {
          return sendJson(res, 200, { verified: false, status: 'pending_sms', message: 'SMS not received yet' });
        }
        if (sms.claimed) {
          return sendJson(res, 200, { verified: false, status: 'denied', message: 'Duplicate TrxID: already claimed' });
        }
        if (sms.amount + 0.01 < expectedAmount) {
          return sendJson(res, 200, {
            verified: false,
            status: 'denied',
            message: `Insufficient amount: received ${sms.amount}, expected ${expectedAmount}`,
          });
        }
        if (senderFilter && sms.senderPhone && sms.senderPhone !== senderFilter) {
          return sendJson(res, 200, { verified: false, status: 'denied', message: 'Sender phone mismatch' });
        }

        const claimed = store.claimSms(trxId, referenceId);
        if (!claimed) {
          return sendJson(res, 200, { verified: false, status: 'denied', message: 'Already claimed concurrently' });
        }
        return sendJson(res, 200, { verified: true, status: 'verified', trxId, amount: sms.amount, provider: sms.provider });
      }

      if (pathname === '/api/verify-usdt' && req.method === 'POST') {
        const body = await readBody(req);
        const networkId = String(body.network || 'polygon').toLowerCase().trim();
        const txHash = normalizeTxHash(body.txHash || body.transactionId || '', networkId);
        const expectedUsdt = Number(body.expectedUsdt);
        const referenceId = String(body.referenceId || body.orderId || 'verify').trim();

        if (!txHash) {
          return sendJson(res, 400, { verified: false, status: 'denied', message: 'Invalid TxHash' });
        }
        if (!Number.isFinite(expectedUsdt) || expectedUsdt <= 0) {
          return sendJson(res, 400, { verified: false, status: 'denied', message: 'Invalid expectedUsdt' });
        }

        const txKey = `${networkId}:${txHash}`;
        if (store.getCrypto(txKey)) {
          return sendJson(res, 200, { verified: false, status: 'denied', message: 'Duplicate TxHash: already claimed' });
        }

        const recipientAddress =
          networkId === 'trc20'
            ? wallets.trc20
            : wallets[networkId] || (networkId === 'polygon' || networkId === 'arbitrum' ? wallets.bep20 : '');

        const chainRes = await usdtVerifier({ networkId, txHash, recipientAddress });
        if (chainRes.status !== 'verified') {
          return sendJson(res, 200, { verified: false, status: chainRes.status, message: chainRes.reason });
        }
        if (chainRes.amountUsdt + 0.05 < expectedUsdt) {
          return sendJson(res, 200, {
            verified: false,
            status: 'denied',
            message: `Insufficient USDT: sent ${chainRes.amountUsdt}, required ${expectedUsdt}`,
          });
        }

        const claimed = store.claimCrypto(txKey, {
          networkId,
          txHash,
          amountUsdt: chainRes.amountUsdt,
          referenceId,
          claimedAt: new Date().toISOString(),
        });
        if (!claimed) {
          return sendJson(res, 200, { verified: false, status: 'denied', message: 'Duplicate TxHash' });
        }
        return sendJson(res, 200, {
          verified: true,
          status: 'verified',
          txHash,
          networkId,
          amountUsdt: chainRes.amountUsdt,
        });
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, 500, { success: false, error: err?.message || 'Server error' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  loadDotEnvIfPresent(path.resolve(process.cwd(), '.env'));
  const port = Number(process.env.PORT) || 3000;
  if (!process.env.WEBHOOK_SECRET) {
    console.warn('[amarbazar-pay] Warning: WEBHOOK_SECRET is not set; /api/payment will reject all requests until configured.');
  }
  const server = createPayServer();
  server.listen(port, () => {
    console.log(`[amarbazar-pay] Listening on http://0.0.0.0:${port}`);
  });
}

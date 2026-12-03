/**
 * Bangladesh MFS SMS & Webhook Payload Parser (MacroDroid-ready).
 * Supports bKash, Nagad, Rocket (16216), and Upay.
 */

const BN_TO_EN_DIGITS = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

const OFFICIAL_SENDER_TOKENS = [
  { token: 'bkash', provider: 'bkash' },
  { token: '16247', provider: 'bkash' },
  { token: 'nagad', provider: 'nagad' },
  { token: '16167', provider: 'nagad' },
  { token: '16216', provider: 'rocket' },
  { token: 'rocket', provider: 'rocket' },
  { token: 'dbbl', provider: 'rocket' },
  { token: 'upay', provider: 'upay' },
  { token: '16268', provider: 'upay' },
];

export function normalizeDigits(str) {
  return String(str || '').replace(/[০-৯]/g, (d) => BN_TO_EN_DIGITS[d] || d);
}

export function normalizeTrxId(raw) {
  return normalizeDigits(raw)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function normalizeBdPhone(raw) {
  const digits = normalizeDigits(raw).replace(/\D/g, '');
  if (/^8801[3-9]\d{8}$/.test(digits)) return digits.slice(2);
  if (/^01[3-9]\d{8}$/.test(digits)) return digits;
  return '';
}

export function detectProviderFromSender(fromHeader) {
  const lower = String(fromHeader || '').trim().toLowerCase();
  if (!lower) return null;
  for (const entry of OFFICIAL_SENDER_TOKENS) {
    if (lower.includes(entry.token)) return entry.provider;
  }
  return null;
}

function detectProviderFromBody(text) {
  const lower = text.toLowerCase();
  if (lower.includes('bkash') || text.includes('বিকাশ')) return 'bkash';
  if (lower.includes('nagad') || text.includes('নগদ')) return 'nagad';
  if (lower.includes('16216') || lower.includes('rocket') || lower.includes('dbbl') || text.includes('রকেট')) return 'rocket';
  if (lower.includes('upay') || text.includes('উপায়')) return 'upay';
  return 'mfs';
}

function isIncomingMoneySms(text) {
  const lower = text.toLowerCase();
  if (/(otp|pin|verification code|you have sent|sent tk|cash out|mobile recharge|পিন|ওটিপি|ক্যাশ আউট|পাঠিয়েছেন)/i.test(lower)) {
    return false;
  }
  return /(received|cash in|payment|money received|deposited|you got|পেয়েছেন|ক্যাশ ইন|এসেছে)/i.test(lower);
}

export function parseIncomingMfsSms({ from = '', text = '' } = {}) {
  const normalized = normalizeDigits(text).trim();
  if (!normalized || normalized.length < 12) return null;
  if (!isIncomingMoneySms(normalized)) return null;

  const senderProvider = detectProviderFromSender(from);
  if (String(from || '').trim() && !senderProvider) return null;

  const provider = senderProvider || detectProviderFromBody(normalized);

  const trxMatch =
    normalized.match(/(?:trxid|txnid|trx\s*id|txn\s*id|transaction\s*id)\s*[:\-]?\s*([a-z0-9]{6,18})/i) ||
    normalized.match(/\b(trx|txn)\s+([a-z0-9]{6,18})\b/i);

  const rawTrx = trxMatch ? (trxMatch[2] || trxMatch[1]) : '';
  const trxId = normalizeTrxId(rawTrx);
  if (!trxId || trxId.length < 6) return null;

  const amtMatch =
    normalized.match(/(?:received(?:\s+payment|\s+money)?|cash\s*in|payment(?:\s+of)?|পেয়েছেন|ক্যাশ\s*ইন)\s*(?:of\s*)?(?:tk|bdt|৳|টাকা)\.?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i) ||
    normalized.match(/(?:tk|bdt|৳)\.?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i);

  const amount = amtMatch ? Number(String(amtMatch[1]).replace(/,/g, '')) : 0;
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const phoneMatch =
    normalized.match(/(?:from|sender|প্রেরক|হতে)\s*(?:a\/c|account|no\.?|number)?\s*[:\-]?\s*((?:\+?88)?01[3-9]\d{8})/i) ||
    normalized.match(/\b((?:\+?88)?01[3-9]\d{8})\b/);
  const senderPhone = phoneMatch ? normalizeBdPhone(phoneMatch[1]) : '';

  return { provider, trxId, amount, senderPhone };
}

export function parseStructuredOrSmsPayload(rawObj = {}) {
  const rawSenderField = String(rawObj.sender || '').trim();
  const structuredPlatform = String(rawObj.platform || '').trim().toLowerCase();
  const fromCandidate = String(
    rawObj.from ||
    rawObj.address ||
    rawObj.number ||
    (rawSenderField && !normalizeBdPhone(rawSenderField) ? rawSenderField : '') ||
    structuredPlatform ||
    ''
  ).trim();
  const text = String(rawObj.raw_message || rawObj.text || rawObj.message || rawObj.body || rawObj.msg || '').trim();
  const structuredTrx = normalizeTrxId(rawObj.trx_id || rawObj.trxId || '');
  const structuredAmount = Number(rawObj.amount);
  const structuredSender = normalizeBdPhone(rawSenderField);

  let parsed = text ? parseIncomingMfsSms({ from: fromCandidate, text }) : null;
  if (!parsed && structuredTrx.length >= 6 && Number.isFinite(structuredAmount) && structuredAmount > 0) {
    const platMap = { bkash: 'bkash', nagad: 'nagad', rocket: 'rocket', upay: 'upay' };
    parsed = {
      provider: platMap[structuredPlatform] || 'mfs',
      trxId: structuredTrx,
      amount: structuredAmount,
      senderPhone: structuredSender,
    };
  }

  return { parsed, hasContent: Boolean(text || (structuredTrx && structuredAmount > 0)) };
}

# amarbazar-pay — 0% Fee BD MFS (MacroDroid) & On-Chain USDT Auto-Verification

Zero-fee payment automation server for **Bangladesh MFS (bKash, Nagad, Rocket, Upay)** via **MacroDroid (Play Store)** and **Direct On-Chain USDT (Polygon PoS, BSC BEP20, Arbitrum, TRON TRC20)**.

Zero dependencies — runs on Node.js `>=20` standard library (`node:http`, `node:crypto`, `fetch`), compatible with:
- **MacroDroid (Android Play Store — Transparent, Self-Controlled SMS Automation)** — `POST` JSON (`x-webhook-secret`, `{"from":"[sms_number]","text":"[sms_message]"}`), `application/x-www-form-urlencoded`, or `GET` query params
- **BD Retailers (`webmaa`) Direct Integration & Relay**

> Note: **BD Retailers (`https://bdretailers.com`) already runs this exact webhook & USDT RPC verification engine natively** on its Next.js API (`/api/payments/sms-webhook` and `/api/payments/verify-crypto`) without needing a second server! Use this repo if you want an independent webhook server or relay.

## Quick Start

```bash
cp .env.example .env
# Edit WEBHOOK_SECRET and wallet addresses inside .env
npm start
```

Run tests:

```bash
npm test
```

## Endpoints

- `POST` or `GET` `/api/payment` (alias `/webhook`): Receives incoming SMS webhook notifications (`x-webhook-secret: <WEBHOOK_SECRET>` or `Authorization: <WEBHOOK_SECRET>`), stores by unique `trxId`, optionally relays to `RELAY_WEBHOOK_URL`, and returns `{"success": true, "message": "Payment received"}`.
- `POST` `/api/verify-local`: Atomically verifies and claims `{ trxId, expectedAmount, senderNumber?, referenceId? }` (blocks underpayment and duplicate reuse).
- `POST` `/api/verify-usdt`: Directly verifies `{ network: "polygon" | "bep20" | "arbitrum" | "trc20", txHash, expectedUsdt }` against free public blockchain RPC nodes / TronGrid with double-spend replay protection.
- `GET` `/health`: Server health status.

## Android MacroDroid Exact Setup (বাংলা ও English)

1. Play Store থেকে **MacroDroid** ইনস্টল করে **Add Macro (+)** ট্যাপ করুন।
2. **Triggers (+)** → **Phone** → **SMS Received** → **Any Number** (অথবা নির্দিষ্ট `bKash, NAGAD, 16216`) → **OK**।
3. **Actions (+)** → **Connectivity** → **HTTP Request**:
   - **Request Method:** `POST`
   - **URL To Request:** `https://bdretailers.com/api/payments/sms-webhook?shopId=main` *(অথবা আপনার স্টোরের/সার্ভারের Webhook URL)*
   - **Header Params (+):**
     - `Content-Type` = `application/json`
     - `x-webhook-secret` = আপনার Secret Key
   - **Content / Request Body:**
     ```json
     {"from":"[sms_number]","text":"[sms_message]"}
     ```
4. নিচে নাম দিয়ে ডান পাশের **✓ (Save)** বাটনে সেভ করুন।

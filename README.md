# amarbazar-pay — 0% Fee BD MFS & On-Chain USDT Auto-Verification

Zero-fee payment automation server for **Bangladesh MFS (bKash, Nagad, Rocket, Upay)** and **Direct On-Chain USDT (Polygon PoS, BSC BEP20, Arbitrum, TRON TRC20)**.

Zero dependencies — runs on Node.js `>=20` standard library (`node:http`, `node:crypto`, `fetch`), compatible with:
- **PayTrace SxR (`Mr-SxR/bKash-Nagad-Payment-Auto-Verification`)** — `POST` JSON & `GET` query params (`Authorization: <secret>`)
- **MacroDroid / Android SMS Forwarder** — `POST` JSON (`x-webhook-secret`, `{"from":"{sender}","text":"{message}"}`)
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

- `POST` or `GET` `/api/payment` (alias `/webhook`): Receives incoming payment SMS / PayTrace SxR events (`Authorization: <WEBHOOK_SECRET>` or `x-webhook-secret: <WEBHOOK_SECRET>`), stores by unique `trxId`, optionally relays to `RELAY_WEBHOOK_URL`, and returns `{"success": true, "message": "Payment received"}`.
- `POST` `/api/verify-local`: Atomically verifies and claims `{ trxId, expectedAmount, senderNumber?, referenceId? }` (blocks underpayment and duplicate reuse).
- `POST` `/api/verify-usdt`: Directly verifies `{ network: "polygon" | "bep20" | "arbitrum" | "trc20", txHash, expectedUsdt }` against free public blockchain RPC nodes / TronGrid with double-spend replay protection.
- `GET` `/health`: Server health status.

## Android App Settings (বাংলা)

### ১) PayTrace SxR (`Mr-SxR`) অ্যাপ:
- **Server URL:** `https://bdretailers.com/api/payments/sms-webhook?shopId=main` *(অথবা আপনার `amarbazar-pay` সার্ভার URL `/api/payment`)*
- **Secret Key:** আপনার কনফিগার করা Secret
- **Method:** `POST` (অথবা `GET` উভয়ই সাপোর্টেড)

### ২) MacroDroid (Play Store — ১০০% ফ্রি):
- **Trigger:** SMS Received → Contact/Sender filter: `bKash, NAGAD, 16216, upay`
- **Action:** HTTP Request (`POST`, Content-Type `application/json`)
- **Header:** `x-webhook-secret` = আপনার Secret
- **Body:** `{"from":"{sms_number}","text":"{sms_message}"}`

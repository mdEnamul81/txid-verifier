# Telegram TXID deposit backend

This service runs the Telegram bot and the SMS-to-payment verifier together.

## Required environment variables

Copy `.env.example` to your hosting provider's environment variables:

- `DATABASE_URL`: PostgreSQL connection string
- `DATABASE_SSL=true` for hosted PostgreSQL when required
- `TELEGRAM_BOT_TOKEN`: token from BotFather
- `TELEGRAM_ADMIN_IDS`: comma-separated numeric Telegram user IDs allowed to administer settings
- `DEVICE_API_KEY`: long random secret shared with the Android SMS-forwarder
- `BKASH_PERSONAL`, `NAGAD_PERSONAL`: receiving Personal Wallet numbers (Send Money)
- `MIN_DEPOSIT`: initial minimum; can later be changed by the admin in Telegram

## Admin commands

- `/settings` — show current deposit settings
- `/setmin 100` — change minimum deposit
- `/setbkash 01XXXXXXXXX` — change bKash receiving number
- `/setnagad 01XXXXXXXXX` — change Nagad receiving number

Only IDs listed in `TELEGRAM_ADMIN_IDS` can use these commands.

## Payment verification flow

1. User chooses Deposit, enters amount and selects bKash or Nagad.
2. Bot displays the receiving wallet number and exact amount.
3. User sends money and submits the transaction ID.
4. The Android SMS-forwarder posts the incoming payment SMS to `POST /api/sms` with header `x-device-key: DEVICE_API_KEY`.
5. The service matches wallet method, exact amount and TXID, then atomically marks the TXID used and credits the Telegram user's balance once.

**Important:** This is SMS-evidence verification for Personal Wallets, not a direct bKash/Nagad API integration. The receiving phone must receive the genuine incoming-payment SMS and the SMS-forwarder must be running with SMS permission and network access. Parser formats must be tested against redacted real SMS samples before accepting live deposits. Do not use this for live money until that test is complete.

## Run

```sh
npm install
npm test
npm start
```

The service creates its database tables on startup and exposes `GET /health`.

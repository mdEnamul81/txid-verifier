# BazerBD Pay v2 — Cloudflare deployment

Production deployment configuration is ready for the existing txid-verifier Worker and txid-db D1 database. Production branch: cloudflare-pay-v2. Root directory: cloudflare. Build command: none. Deploy command: npx wrangler deploy (keep_vars is enabled in wrangler.jsonc). Disable preview builds. Use the Free plan only.

Keep ADMIN_KEY as an existing encrypted runtime secret. Never commit credentials. Existing database tables: devices, payments, audit, payment_methods. Test GET /health after deployment. SMS reports require independent payment verification before credit. Telegram automatic balance integration is not included.

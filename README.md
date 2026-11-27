# Shopify Catalog Price Monitor

Apify Store actor that reads Shopify store public product feeds (`/products.json?limit=250&page=N`), compares each run against the previous snapshot keyed by domain hash, and pushes pay-per-event items for new products, price drops, price increases, restocks, out-of-stock items, and unchanged items.

## What it does

- Validates store URLs against SSRF risks: HTTPS only, blocks localhost, private IP ranges (RFC 1918), link-local, CGNAT, and `.local` / `.internal` hostnames, plus DNS lookup validation.
- Pages cleanly through public product feeds until empty or `maxProductsPerStore` (up to `2,000`) is reached, with short retry on HTTP 429 or 5xx.
- Detects six event types: `new`, `price_drop`, `price_increase`, `restocked`, `out_of_stock`, and `unchanged`.
- Pushes one item per event via `Actor.pushData(item, 'product-event')` for Apify Store Pay-Per-Event billing and stops when `chargedCount` hits zero.

## Files

| File | Purpose |
|------|---------|
| `.actor/actor.json` | Actor spec 1, name `shopify-catalog-price-monitor`, version 1.0 |
| `.actor/input_schema.json` | `storeUrls`, `maxProductsPerStore`, `onlyChanges`, `requestDelayMs` |
| `Dockerfile` | `FROM apify/actor-node:22` |
| `package.json` | ESM, `apify` v3 |
| `src/url-guard.js` | URL normalization, SSRF blocklist, and DNS range check |
| `src/parser.js` | `/products.json` paging, retry, and field normalization |
| `src/diff.js` | Snapshot diff by domain hash |
| `src/main.js` | Actor entry point (`Actor.init` / `Actor.exit`) and `runMonitor` engine |
| `DEPLOY-APIFY-5MIN.md` | 5-minute `apify push`, Console PPE setup, and payout checklist |
| `test/actor.test.mjs` | Offline `node:test` suite with local HTTP mock server |

## Local test

```bash
node --test test/actor.test.mjs
```

No `npm install` needed for the offline test suite (uses built-in `node:test` and `node:http`).

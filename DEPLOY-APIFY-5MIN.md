# Deploy Shopify Catalog Price Monitor to Apify Store (5-Minute Guide)

This guide covers publishing `shopify-catalog-price-monitor` on Apify Store using the Pay-Per-Event (PPE) billing model and checking payout options from Vietnam.

## Prerequisites
- Node.js 22+ installed locally (`node --version`).
- Apify CLI installed globally: `npm install -g apify-cli`.
- Verified Apify creator account.

## 1. Local verification before upload
From `apify-actor/`, run the offline test suite (zero external requests):

```bash
node --test test/actor.test.mjs
```

All tests must pass before pushing to Apify.

## 2. Log in and push the Actor
1. Run `apify login` and authenticate with your Apify Console API token.
2. Inside `apify-actor/`, run:

```bash
apify push
```

Apify reads `.actor/actor.json`, `.actor/input_schema.json`, and `Dockerfile` automatically. Wait for the cloud build to finish with status `Succeeded`.

## 3. Configure Pay-Per-Event (PPE) in Apify Console
Pricing is configured in Apify Console, not inside `actor.json`:
1. Open your Actor in Apify Console -> **Publication** / **Monetization**.
2. Set monetization model to **Pay per event (PPE)**.
3. Add event name `product-event` (must match `PAY_PER_EVENT_TAG` in `src/main.js`).
4. Suggested starting price: `$0.002` to `$0.005` per `product-event` (Apify takes a 20% creator commission and deducts platform compute cost per their 2026 PPE rules).
5. Run one live test against a public Shopify storefront (`onlyChanges: false` for the initial baseline snapshot, then `onlyChanges: true` on scheduled runs) so Apify's Store quality check sees a green run with real dataset output.

## 4. Vietnam Payout Verification
Before building more paid Actors, open **Console -> Monetization / Payouts** to confirm the payout method shown for your Vietnam account:
- Apify documentation lists monthly payouts with Wise minimum `$20 USD` and SWIFT international wire minimum `$100 USD` (intermediary bank fees typically apply on SWIFT).
- Complete KYC / tax information before publishing paid pricing to avoid payout holds.

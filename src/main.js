import { fileURLToPath } from 'node:url';
import { validatePublicUrl } from './url-guard.js';
import { fetchProductsPage } from './parser.js';
import { loadSnapshot, saveSnapshot, diffProducts, buildNewSnapshot, getDomainKey } from './diff.js';

const PAY_PER_EVENT_TAG = 'product-event';
const DEFAULT_BUDGET_CAP = 100000;

export function getConfig(input) {
  const src = input && typeof input === 'object' ? input : {};
  const maxRaw = typeof src.maxProductsPerStore === 'number' && Number.isFinite(src.maxProductsPerStore)
    ? Math.floor(src.maxProductsPerStore)
    : 250;
  const delayRaw = typeof src.requestDelayMs === 'number' && Number.isFinite(src.requestDelayMs)
    ? Math.max(0, Math.floor(src.requestDelayMs))
    : 500;
  return {
    storeUrls: Array.isArray(src.storeUrls) ? src.storeUrls : [],
    maxProductsPerStore: Math.max(1, Math.min(2000, maxRaw)),
    onlyChanges: src.onlyChanges !== undefined ? Boolean(src.onlyChanges) : true,
    requestDelayMs: Math.min(60000, delayRaw)
  };
}

export async function runMonitor(rawInput, deps = {}) {
  const config = getConfig(rawInput);
  const validateUrl = deps.validatePublicUrl || validatePublicUrl;
  const fetchPage = deps.fetchProductsPage || fetchProductsPage;
  const pushData = deps.pushData || (async () => ({ chargedCount: 1 }));
  const setValue = deps.setValue || (async () => {});
  const kvs = deps.kvs || { getValue: async () => undefined, setValue: async () => {} };
  const budgetCap = typeof deps.budgetCap === 'number' ? deps.budgetCap : DEFAULT_BUDGET_CAP;
  const initialUsed = typeof deps.initialUsed === 'number' ? deps.initialUsed : 0;

  let remainingBudget = Math.max(0, budgetCap - initialUsed);
  const pushed = [];
  const storeSummaries = [];

  for (const rawUrl of config.storeUrls) {
    if (remainingBudget <= 0) break;
    const guard = await validateUrl(rawUrl);
    if (!guard.valid) {
      storeSummaries.push({ url: rawUrl, skipped: true, reason: guard.reason });
      continue;
    }

    const domainKey = `snapshot_${getDomainKey(guard.url)}`;
    const oldSnapshot = await loadSnapshot(kvs, domainKey);
    const oldMap = oldSnapshot.products || {};

    const newProducts = [];
    let page = 1;
    let fetchError = null;

    while (newProducts.length < config.maxProductsPerStore) {
      const pageRes = await fetchPage(guard.url, page, 250, page === 1 ? 0 : config.requestDelayMs);
      if (!pageRes.ok) {
        fetchError = pageRes.error;
        break;
      }
      if (pageRes.products.length === 0) break;

      for (const product of pageRes.products) {
        if (newProducts.length >= config.maxProductsPerStore) break;
        newProducts.push(product);
      }
      if (pageRes.products.length < 250) break;
      page += 1;
    }

    if (fetchError && newProducts.length === 0) {
      storeSummaries.push({ url: guard.url, skipped: false, error: fetchError, pushedCount: 0 });
      continue;
    }

    const events = diffProducts({ products: oldMap, metadata: oldSnapshot.metadata || {} }, newProducts);
    let storePushed = 0;

    for (const event of events) {
      if (event.eventType === 'unchanged' && config.onlyChanges) continue;
      if (remainingBudget <= 0) break;

      const item = {
        eventType: event.eventType,
        domain: guard.hostname,
        url: guard.url,
        product: event.product,
        previous: event.previous,
        snapshotId: domainKey,
        timestamp: new Date().toISOString()
      };

      const chargeRes = await pushData(item, PAY_PER_EVENT_TAG);
      const chargeLimitHit = Boolean(
        deps.enforceCharging !== false &&
        chargeRes && (
          chargeRes.eventChargeLimitReached === true ||
          (!('eventChargeLimitReached' in chargeRes) && 'chargedCount' in chargeRes && chargeRes.chargedCount === 0)
        )
      );
      if (chargeLimitHit) {
        remainingBudget = 0;
        break;
      }
      const charged = chargeRes && typeof chargeRes.chargedCount === 'number' ? chargeRes.chargedCount : 1;
      remainingBudget -= charged;
      pushed.push(item);
      storePushed += 1;
    }

    const newSnapshot = buildNewSnapshot(newProducts);
    await saveSnapshot(kvs, domainKey, newSnapshot);
    storeSummaries.push({
      url: guard.url,
      skipped: false,
      fetchedProducts: newProducts.length,
      pushedCount: storePushed,
      error: fetchError
    });
  }

  const output = { pushedEvents: pushed.length, stores: storeSummaries };
  await setValue('OUTPUT', output);
  console.log(JSON.stringify(output));
  return { output, pushed };
}

async function runCli() {
  const { Actor } = await import('apify');
  await Actor.init();
  try {
    const input = await Actor.getInput();
    const kvs = await Actor.openKeyValueStore();
    const res = await runMonitor(input, {
      kvs,
      pushData: (item, eventName) => Actor.pushData(item, eventName),
      setValue: (key, val) => Actor.setValue(key, val),
      validatePublicUrl,
      fetchProductsPage
    });
    Actor.log.info('Run summary', res.output);
    await Actor.exit();
  } catch (err) {
    Actor.log.error('Actor failed', { error: err?.message || String(err) });
    await Actor.fail(err?.message || String(err));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runCli().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

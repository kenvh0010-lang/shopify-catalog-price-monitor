import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { validatePublicUrl } from '../src/url-guard.js';
import { fetchProductsPage } from '../src/parser.js';
import { runMonitor, getConfig } from '../src/main.js';

function createMemoryKvs() {
  const map = new Map();
  return {
    async getValue(k) { return map.get(k); },
    async setValue(k, v) { map.set(k, v); }
  };
}

test('url-guard blocks http, private IPs, localhost, internal/local suffixes and accepts public https', async () => {
  const mockDns = async () => [{ address: '93.184.216.34' }];
  assert.equal((await validatePublicUrl('http://shop.example.org', mockDns)).reason, 'not_https');
  assert.equal((await validatePublicUrl('https://localhost:3000/feed', mockDns)).reason, 'forbidden_hostname');
  assert.equal((await validatePublicUrl('https://10.0.0.1/feed', mockDns)).reason, 'private_ip_range');
  assert.equal((await validatePublicUrl('https://127.0.0.1/feed', mockDns)).reason, 'private_ip_range');
  assert.equal((await validatePublicUrl('https://172.16.0.1/feed', mockDns)).reason, 'private_ip_range');
  assert.equal((await validatePublicUrl('https://192.168.1.5/feed', mockDns)).reason, 'private_ip_range');
  assert.equal((await validatePublicUrl('https://169.254.169.254/latest', mockDns)).reason, 'private_ip_range');
  assert.equal((await validatePublicUrl('https://service.internal/feed', mockDns)).reason, 'forbidden_suffix');
  assert.equal((await validatePublicUrl('https://printer.local/feed', mockDns)).reason, 'forbidden_suffix');
  const ok = await validatePublicUrl('https://myshop.myshopify.com', mockDns);
  assert.equal(ok.valid, true);
  assert.equal(ok.hostname, 'myshop.myshopify.com');

  const dnsPrivate = async () => [{ address: '127.0.0.1' }];
  assert.equal((await validatePublicUrl('https://rebind.myshopify.com', dnsPrivate)).reason, 'private_ip_range');
});

test('getConfig bounds maxProductsPerStore and requestDelayMs safely', () => {
  const c = getConfig({ storeUrls: ['https://a.myshopify.com'], maxProductsPerStore: 999999, requestDelayMs: -10 });
  assert.equal(c.maxProductsPerStore, 2000);
  assert.equal(c.requestDelayMs, 0);
  assert.equal(c.onlyChanges, true);
});

test('mock HTTP server full lifecycle: pagination, diff events (new, price_drop, price_increase, out_of_stock, restocked), onlyChanges, and maxProductsPerStore', async () => {
  let runPhase = 1;
  const page1Phase1 = Array.from({ length: 250 }, (_, idx) => ({
    id: idx + 1,
    title: `Item ${idx + 1}`,
    handle: `item-${idx + 1}`,
    vendor: 'Acme',
    product_type: 'Gear',
    variants: [{ id: 1000 + idx, title: 'Default', sku: `SKU-${idx + 1}`, price: '30.00', compare_at_price: '40.00', available: true }],
    images: [{ src: 'https://cdn.shopify.test/img.jpg' }]
  }));
  const page2Phase1 = [
    {
      id: 251,
      title: 'Item 251',
      handle: 'item-251',
      variants: [{ id: 1251, sku: 'SKU-251', price: '50.00', available: false }],
      images: []
    },
    {
      id: 252,
      title: 'Item 252',
      handle: 'item-252',
      variants: [{ id: 1252, sku: 'SKU-252', price: '20.00', available: true }],
      images: []
    }
  ];

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname !== '/products.json') {
      res.writeHead(404).end('not found');
      return;
    }
    const page = Number(u.searchParams.get('page') || '1');
    res.writeHead(200, { 'content-type': 'application/json' });
    if (runPhase === 1) {
      if (page === 1) res.end(JSON.stringify({ products: page1Phase1 }));
      else if (page === 2) res.end(JSON.stringify({ products: page2Phase1 }));
      else res.end(JSON.stringify({ products: [] }));
      return;
    }
    // Phase 2: Item 1 drops price (30->24), Item 2 increases (30->35), Item 251 restocked (false->true), Item 252 gone/out_of_stock, Item 253 is new
    if (page === 1) {
      const modified = page1Phase1.map((p) => {
        if (p.id === 1) return { ...p, variants: [{ ...p.variants[0], price: '24.00' }] };
        if (p.id === 2) return { ...p, variants: [{ ...p.variants[0], price: '35.00' }] };
        return p;
      });
      res.end(JSON.stringify({ products: modified }));
    } else if (page === 2) {
      res.end(JSON.stringify({
        products: [
          { ...page2Phase1[0], variants: [{ ...page2Phase1[0].variants[0], available: true }] },
          { id: 253, title: 'Item 253', handle: 'item-253', variants: [{ id: 1253, sku: 'SKU-253', price: '19.00', available: true }], images: [] }
        ]
      }));
    } else {
      res.end(JSON.stringify({ products: [] }));
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const kvs = createMemoryKvs();
    const passGuard = async (u) => ({ valid: true, url: u, hostname: 'mock.myshopify.test' });
    const mockFetchPage = (storeUrl, page, limit, delay) => fetchProductsPage(baseUrl, page, limit, 0, fetch);

    // Phase 1: baseline run pushes 252 'new' events across 2 pages
    const pushed1 = [];
    const r1 = await runMonitor(
      { storeUrls: ['https://mock.myshopify.test'], maxProductsPerStore: 500, onlyChanges: true, requestDelayMs: 0 },
      { kvs, validatePublicUrl: passGuard, fetchProductsPage: mockFetchPage, pushData: async (item) => { pushed1.push(item); return { chargedCount: 1 }; } }
    );
    assert.equal(r1.output.pushedEvents, 252);
    assert.equal(pushed1[0].product.discountPct, 25);
    assert.ok(pushed1.every((e) => e.eventType === 'new'));

    // Phase 2: onlyChanges=true emits ONLY the 5 changed items (drop, increase, restocked, out_of_stock, new)
    runPhase = 2;
    const pushed2 = [];
    const r2 = await runMonitor(
      { storeUrls: ['https://mock.myshopify.test'], maxProductsPerStore: 500, onlyChanges: true, requestDelayMs: 0 },
      { kvs, validatePublicUrl: passGuard, fetchProductsPage: mockFetchPage, pushData: async (item) => { pushed2.push(item); return { chargedCount: 1 }; } }
    );
    assert.equal(r2.output.pushedEvents, 5);
    const byId = Object.fromEntries(pushed2.map((e) => [String(e.product.id), e.eventType]));
    assert.deepEqual(byId, {
      '1': 'price_drop',
      '2': 'price_increase',
      '251': 'restocked',
      '252': 'out_of_stock',
      '253': 'new'
    });

    // maxProductsPerStore caps cleanly at 3 items
    const kvs3 = createMemoryKvs();
    const pushed3 = [];
    const r3 = await runMonitor(
      { storeUrls: ['https://mock.myshopify.test'], maxProductsPerStore: 3, onlyChanges: false, requestDelayMs: 0 },
      { kvs: kvs3, validatePublicUrl: passGuard, fetchProductsPage: mockFetchPage, pushData: async (item) => { pushed3.push(item); return { chargedCount: 1 }; } }
    );
    assert.equal(r3.output.pushedEvents, 3);

    // PPE budget stop when chargedCount === 0
    const kvs4 = createMemoryKvs();
    const pushed4 = [];
    await runMonitor(
      { storeUrls: ['https://mock.myshopify.test'], maxProductsPerStore: 10, onlyChanges: false, requestDelayMs: 0 },
      { kvs: kvs4, validatePublicUrl: passGuard, fetchProductsPage: mockFetchPage, pushData: async (item) => { if (pushed4.length >= 2) return { chargedCount: 0 }; pushed4.push(item); return { chargedCount: 1 }; } }
    );
    assert.equal(pushed4.length, 2);

    // Owner/free run with chargedCount === 0 and eventChargeLimitReached === false must NOT abort
    const kvs5 = createMemoryKvs();
    const pushed5 = [];
    await runMonitor(
      { storeUrls: ['https://mock.myshopify.test'], maxProductsPerStore: 4, onlyChanges: false, requestDelayMs: 0 },
      { kvs: kvs5, validatePublicUrl: passGuard, fetchProductsPage: mockFetchPage, pushData: async (item) => { pushed5.push(item); return { chargedCount: 0, eventChargeLimitReached: false }; } }
    );
    assert.equal(pushed5.length, 4);

    // PPE budget stop when eventChargeLimitReached === true
    const kvs6 = createMemoryKvs();
    const pushed6 = [];
    await runMonitor(
      { storeUrls: ['https://mock.myshopify.test'], maxProductsPerStore: 4, onlyChanges: false, requestDelayMs: 0 },
      { kvs: kvs6, validatePublicUrl: passGuard, fetchProductsPage: mockFetchPage, pushData: async (item) => { if (pushed6.length >= 1) return { chargedCount: 0, eventChargeLimitReached: true }; pushed6.push(item); return { chargedCount: 1, eventChargeLimitReached: false }; } }
    );
    assert.equal(pushed6.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

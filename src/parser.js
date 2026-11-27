export function normalizeProduct(p, storeUrl) {
  const firstVariant = Array.isArray(p.variants) && p.variants[0] ? p.variants[0] : {};
  const price = parseFloat(firstVariant.price) || 0;
  const compareAtPrice = parseFloat(firstVariant.compare_at_price) || 0;

  let discountPct = 0;
  if (compareAtPrice > price && compareAtPrice > 0) {
    discountPct = Math.round(((compareAtPrice - price) / compareAtPrice) * 100);
  }

  const cleanUrl = storeUrl.replace(/\/$/, '');
  return {
    id: p.id,
    title: p.title || '',
    handle: p.handle || '',
    url: p.handle ? `${cleanUrl}/products/${p.handle}` : cleanUrl,
    publishedAt: p.published_at || null,
    updatedAt: p.updated_at || null,
    vendor: p.vendor || '',
    productType: p.product_type || '',
    variantId: firstVariant.id || null,
    variantTitle: firstVariant.title || '',
    sku: firstVariant.sku || '',
    price,
    compareAtPrice,
    discountPct,
    available: firstVariant.available !== false,
    image: Array.isArray(p.images) && p.images[0] ? p.images[0].src : null
  };
}

export async function fetchProductsPage(storeUrl, page, limit = 250, delayMs = 0, fetchImpl = fetch) {
  const cleanUrl = storeUrl.replace(/\/$/, '');
  const feedUrl = `${cleanUrl}/products.json?limit=${limit}&page=${page}`;
  const headers = {
    'User-Agent': 'ApifyActor/ShopifyPriceMonitor (https://apify.com/store)'
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    try {
      const response = await fetchImpl(feedUrl, {
        signal: AbortSignal.timeout(10000),
        headers
      });
      if (response.status === 429 || response.status >= 500) {
        if (attempt === 0) continue;
        return { ok: false, status: response.status, products: [], error: `HTTP ${response.status}` };
      }
      if (!response.ok) {
        return { ok: false, status: response.status, products: [], error: `HTTP ${response.status}` };
      }
      const data = await response.json();
      if (!data || !Array.isArray(data.products)) {
        return { ok: false, status: response.status, products: [], error: 'invalid_json_shape' };
      }
      return {
        ok: true,
        status: response.status,
        products: data.products.map((p) => normalizeProduct(p, cleanUrl)),
        error: null
      };
    } catch (error) {
      if (attempt === 0) continue;
      return { ok: false, status: 0, products: [], error: error.message || 'fetch_failed' };
    }
  }
  return { ok: false, status: 0, products: [], error: 'exhausted_retries' };
}

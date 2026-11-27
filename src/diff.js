import crypto from 'crypto';

export function getDomainKey(url) {
  try {
    const hostname = new URL(url).hostname;
    return crypto.createHash('sha256').update(hostname).digest('hex').slice(0, 16);
  } catch {
    return crypto.createHash('sha256').update(url).digest('hex').slice(0, 16);
  }
}

function hashProduct(product) {
  const keyFields = [
    product.id,
    product.title,
    product.price,
    product.compareAtPrice,
    product.discountPct,
    product.available,
    product.variantId,
    product.sku
  ].join('|');
  return crypto.createHash('sha256').update(keyFields).digest('hex').slice(0, 16);
}

export function createEmptySnapshot() {
  return { products: {}, metadata: { lastRun: null, productCount: 0 } };
}

export async function loadSnapshot(kvs, domainKey) {
  try {
    const record = await kvs.getValue(domainKey);
    if (record && record.products) {
      return record;
    }
  } catch {
    // ignore - treat as empty
  }
  return createEmptySnapshot();
}

export async function saveSnapshot(kvs, domainKey, snapshot) {
  snapshot.metadata.lastRun = new Date().toISOString();
  snapshot.metadata.productCount = Object.keys(snapshot.products).length;
  await kvs.setValue(domainKey, snapshot);
}

export function diffProducts(oldSnapshot, newProducts) {
  const events = [];
  const newProductMap = {};

  for (const product of newProducts) {
    const productHash = hashProduct(product);
    const oldProduct = oldSnapshot.products[product.id];

    newProductMap[product.id] = productHash;

    if (!oldProduct) {
      events.push({
        eventType: 'new',
        product,
        previous: null
      });
      continue;
    }

    if (oldProduct.hash === productHash) {
      events.push({
        eventType: 'unchanged',
        product,
        previous: oldProduct.data
      });
      continue;
    }

    const oldData = oldProduct.data;
    let eventType = 'unchanged';

    if (!oldData.available && product.available) {
      eventType = 'restocked';
    } else if (oldData.available && !product.available) {
      eventType = 'out_of_stock';
    } else if (product.price < oldData.price) {
      eventType = 'price_drop';
    } else if (product.price > oldData.price) {
      eventType = 'price_increase';
    }

    events.push({
      eventType,
      product,
      previous: {
        price: oldData.price,
        compareAtPrice: oldData.compareAtPrice,
        discountPct: oldData.discountPct,
        available: oldData.available,
        title: oldData.title
      }
    });
  }

  for (const [oldId, oldProduct] of Object.entries(oldSnapshot.products)) {
    if (!newProductMap[oldId]) {
      events.push({
        eventType: 'out_of_stock',
        product: { ...oldProduct.data, id: oldId, available: false },
        previous: oldProduct.data
      });
    }
  }

  return events;
}

export function buildNewSnapshot(newProducts) {
  const products = {};
  for (const product of newProducts) {
    products[product.id] = {
      hash: hashProduct(product),
      data: product
    };
  }
  return { products, metadata: { lastRun: null, productCount: newProducts.length } };
}

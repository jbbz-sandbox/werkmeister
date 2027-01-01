const MAX_ATTEMPTS = 3;
const TIMEOUT_MS = 2000;

export class InventoryUnavailableError extends Error {}
export class UnknownSkuError extends Error {}

export async function getStock(baseUrl, sku) {
  const url = `${baseUrl}/stock/${encodeURIComponent(sku)}`;
  let cause;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) return (await res.json()).quantity;
      if (res.status === 404) throw new UnknownSkuError(`no such sku: ${sku}`);
      cause = new Error(`inventory answered ${res.status}`);
    } catch (error) {
      if (error instanceof UnknownSkuError) throw error;
      cause = error;
    }
  }
  throw new InventoryUnavailableError("the inventory service is unavailable", { cause });
}

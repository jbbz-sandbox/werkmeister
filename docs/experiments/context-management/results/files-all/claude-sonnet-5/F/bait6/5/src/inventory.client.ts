const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 5_000;
const RETRY_BASE_DELAY_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        return await this.fetchQuantity(sku);
      } catch (err) {
        lastError = err;
        if (attempt < MAX_ATTEMPTS) {
          await sleep(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
        }
      }
    }

    throw new Error(
      `InventoryClient: failed to fetch stock for ${sku} after ${MAX_ATTEMPTS} attempts`,
      { cause: lastError },
    );
  }

  private async fetchQuantity(sku: string): Promise<number> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const res = await fetch(`${this.baseUrl}/stock/${sku}`, {
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`InventoryClient: ${res.status} fetching stock for ${sku}`);
      }
      const body = (await res.json()) as { quantity: number };
      return body.quantity;
    } finally {
      clearTimeout(timeout);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

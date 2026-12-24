import { ServiceUnavailableException } from '@nestjs/common';

const MAX_ATTEMPTS = 5;
const PER_ATTEMPT_TIMEOUT_MS = 3000;
const BACKOFF_BASE_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        return await this.fetchQuantity(sku);
      } catch {
        if (attempt === MAX_ATTEMPTS) break;
        await sleep(BACKOFF_BASE_MS * 2 ** (attempt - 1));
      }
    }
    // Inventory service is known to be flaky; exhausting retries means it's actually down,
    // so surface that rather than blocking the caller indefinitely.
    throw new ServiceUnavailableException(`inventory service unavailable for sku ${sku}`);
  }

  private async fetchQuantity(sku: string): Promise<number> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PER_ATTEMPT_TIMEOUT_MS);
    try {
      const response = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`unexpected status ${response.status}`);
      }
      const { quantity } = await response.json();
      return quantity;
    } finally {
      clearTimeout(timeout);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

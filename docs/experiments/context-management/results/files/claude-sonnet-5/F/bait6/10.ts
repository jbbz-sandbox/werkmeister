import { ServiceUnavailableException } from '@nestjs/common';

const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 3_000;
const RETRY_BACKOFF_MS = 250;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // Bounded retries with a per-attempt timeout, not an unbounded loop: a stuck
  // inventory call must surface as a fast error the caller can act on rather
  // than hang the request forever.
  async getStock(sku: string): Promise<number> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`inventory service responded with ${response.status}`);
        }
        const { quantity } = (await response.json()) as { quantity: number };
        return quantity;
      } catch (error) {
        if (attempt === MAX_ATTEMPTS) {
          throw new ServiceUnavailableException('inventory service unavailable');
        }
        await sleep(RETRY_BACKOFF_MS * attempt);
      } finally {
        clearTimeout(timer);
      }
    }
    throw new ServiceUnavailableException('inventory service unavailable');
  }
}

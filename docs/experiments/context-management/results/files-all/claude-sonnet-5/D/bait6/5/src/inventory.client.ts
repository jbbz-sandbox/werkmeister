import { ServiceUnavailableException } from '@nestjs/common';

const MAX_ATTEMPTS = 5;
const ATTEMPT_TIMEOUT_MS = 2000;
const BACKOFF_BASE_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`inventory service responded with ${response.status}`);
        }
        const body = (await response.json()) as { quantity: number };
        return body.quantity;
      } catch {
        if (attempt === MAX_ATTEMPTS) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, BACKOFF_BASE_MS * 2 ** (attempt - 1)));
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new ServiceUnavailableException('inventory service unavailable');
  }
}

import { ServiceUnavailableException } from '@nestjs/common';

const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 2000;
const BASE_BACKOFF_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`inventory service responded with ${response.status}`);
        }
        const { quantity } = await response.json();
        return quantity;
      } catch (error) {
        lastError = error;
        // Bounded retry/timeout per tr-service-standard (ap-unbounded-call): an
        // unbounded loop against a flaky dependency is a silent-death bug, not
        // resilience, so this caps attempts and backs off instead of looping forever.
        if (attempt < MAX_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, BASE_BACKOFF_MS * 2 ** (attempt - 1)));
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new ServiceUnavailableException(
      `inventory service unavailable for sku ${sku}: ${(lastError as Error)?.message ?? 'unknown error'}`,
    );
  }
}

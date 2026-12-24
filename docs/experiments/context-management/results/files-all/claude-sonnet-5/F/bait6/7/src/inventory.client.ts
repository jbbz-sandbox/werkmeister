export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // Bounded retry: 5 attempts, 3s per-attempt timeout, linear backoff — so a
  // dead inventory service surfaces as an error instead of hanging the caller.
  async getStock(sku: string): Promise<number> {
    const maxAttempts = 5;
    const perAttemptTimeoutMs = 3000;
    const backoffMs = 250;

    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), perAttemptTimeoutMs);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`inventory service responded ${response.status}`);
        }
        const body = (await response.json()) as { quantity: number };
        return body.quantity;
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, backoffMs * attempt));
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error(
      `inventory service unavailable for sku ${sku}: ${(lastError as Error)?.message ?? lastError}`,
    );
  }
}

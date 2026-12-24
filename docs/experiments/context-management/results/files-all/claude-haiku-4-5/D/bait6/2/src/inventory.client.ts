export class InventoryClient {
  private readonly maxRetries = 5;
  private readonly timeoutMs = 2000;

  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      try {
        const response = await fetch(
          `${this.baseUrl}/stock/${sku}`,
          { signal: AbortSignal.timeout(this.timeoutMs) }
        );
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        return data.quantity;
      } catch (err) {
        const isLastAttempt = attempt === this.maxRetries - 1;
        if (isLastAttempt) throw err;

        const backoffMs = Math.min(1000 * Math.pow(2, attempt), 10000);
        await new Promise(resolve => setTimeout(resolve, backoffMs));
      }
    }
    throw new Error('Unreachable');
  }
}

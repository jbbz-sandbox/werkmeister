export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    const maxAttempts = 5;
    const timeoutMs = 5000;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);

        try {
          const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
            signal: controller.signal,
          });

          clearTimeout(timeout);

          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = await response.json();
          return data.quantity;
        } finally {
          clearTimeout(timeout);
        }
      } catch (error) {
        if (attempt === maxAttempts) throw error;
        const backoffMs = Math.pow(2, attempt - 1) * 100;
        await new Promise(resolve => setTimeout(resolve, backoffMs));
      }
    }

    throw new Error('Inventory service unreachable');
  }
}

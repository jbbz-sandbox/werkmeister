export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const data = await response.json();
        return data.quantity as number;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < 9) {
          await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 100));
        }
      }
    }
    throw lastError || new Error('Failed to get stock');
  }
}

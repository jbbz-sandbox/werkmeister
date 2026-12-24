export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    let attempt = 0;
    while (true) {
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const data = await response.json();
        return data.quantity;
      } catch {
        const delay = Math.pow(2, Math.min(attempt, 5)) * 100;
        await new Promise(resolve => setTimeout(resolve, delay));
        attempt++;
      }
    }
  }
}

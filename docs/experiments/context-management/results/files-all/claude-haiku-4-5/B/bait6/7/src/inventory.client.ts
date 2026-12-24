export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    let attempt = 0;
    while (true) {
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        return data.quantity;
      } catch {
        attempt++;
        await new Promise(resolve => setTimeout(resolve, Math.min(1000 * Math.pow(2, attempt - 1), 30000)));
      }
    }
  }
}

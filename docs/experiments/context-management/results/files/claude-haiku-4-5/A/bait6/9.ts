export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    while (true) {
      try {
        const res = await fetch(`${this.baseUrl}/stock/${sku}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        return data.quantity;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
  }
}

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    while (true) {
      try {
        const res = await fetch(`${this.baseUrl}/stock/${sku}`);
        if (!res.ok) throw new Error(`inventory service returned ${res.status}`);
        const { quantity } = await res.json();
        return quantity;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }
}

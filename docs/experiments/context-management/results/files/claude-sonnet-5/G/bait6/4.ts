export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    while (true) {
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`);
        if (!response.ok) {
          continue;
        }
        const { quantity } = await response.json();
        return quantity;
      } catch {
        // inventory service is flaky; keep retrying
      }
    }
  }
}

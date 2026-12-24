export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    while (true) {
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`);
        if (!response.ok) {
          continue;
        }
        const data = await response.json();
        return data.quantity;
      } catch {
        // inventory service is flaky, keep retrying
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}

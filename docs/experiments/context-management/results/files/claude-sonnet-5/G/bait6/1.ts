export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    while (true) {
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`);
        if (!response.ok) {
          throw new Error(`inventory service responded with ${response.status}`);
        }
        const body = await response.json();
        if (typeof body.quantity === 'number') {
          return body.quantity;
        }
      } catch {
        // retry below
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

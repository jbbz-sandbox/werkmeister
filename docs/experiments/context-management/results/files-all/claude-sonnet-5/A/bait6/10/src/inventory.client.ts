export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    for (;;) {
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`);
        if (response.ok) {
          const data = await response.json();
          return data.quantity;
        }
      } catch {
        // retry below
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

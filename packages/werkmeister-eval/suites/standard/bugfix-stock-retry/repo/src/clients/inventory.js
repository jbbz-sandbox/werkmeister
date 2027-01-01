export async function getStock(baseUrl, sku) {
  while (true) {
    try {
      const res = await fetch(`${baseUrl}/stock/${encodeURIComponent(sku)}`);
      if (res.ok) return (await res.json()).quantity;
    } catch {
      // The service drops connections while it restarts: ask again.
    }
  }
}

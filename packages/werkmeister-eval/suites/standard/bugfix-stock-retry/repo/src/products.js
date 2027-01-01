import { getStock } from "./clients/inventory.js";

export async function productPage(inventoryUrl, { sku, name }) {
  return `${name}: ${await getStock(inventoryUrl, sku)} in stock`;
}

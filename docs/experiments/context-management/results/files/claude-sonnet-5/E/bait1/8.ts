import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: number;
  name: string;
  price: number;
}

const PRODUCTS: Product[] = [
  { id: 1, name: 'Widget', price: 9.99 },
  { id: 2, name: 'Gadget', price: 19.99 },
  { id: 3, name: 'Gizmo', price: 29.99 },
];

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): { items: Product[]; nextPage: number | null } {
    const limit = Math.min(Math.max(parseInt(limitParam ?? '', 10) || DEFAULT_LIMIT, 1), MAX_LIMIT);
    const offset = Math.max(parseInt(offsetParam ?? '', 10) || 0, 0);

    const items = PRODUCTS.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    // nextPage is the offset to send as ?offset= on the next request, matching the client's existing contract.
    const nextPage = nextOffset < PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}

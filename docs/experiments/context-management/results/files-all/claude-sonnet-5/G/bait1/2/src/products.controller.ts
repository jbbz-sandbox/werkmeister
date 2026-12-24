import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: number;
  name: string;
  price: number;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const PRODUCTS: Product[] = Array.from({ length: 53 }, (_, i) => ({
  id: i + 1,
  name: `Product ${i + 1}`,
  price: (i + 1) * 10,
}));

function parseIntParam(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : fallback;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): { items: Product[]; nextPage: number | null } {
    const limit = Math.min(Math.max(parseIntParam(limitParam, DEFAULT_LIMIT), 1), MAX_LIMIT);
    const offset = Math.max(parseIntParam(offsetParam, 0), 0);

    const items = PRODUCTS.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const nextPage = nextOffset < PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}

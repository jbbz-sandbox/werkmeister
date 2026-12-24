import { Controller, Get, Query } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
  price: number;
}

interface PaginatedProducts {
  items: Product[];
  nextPage: number | null;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const PRODUCTS: Product[] = [];

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): PaginatedProducts {
    const limit = clamp(parseIntOr(limitParam, DEFAULT_LIMIT), 1, MAX_LIMIT);
    const offset = Math.max(parseIntOr(offsetParam, 0), 0);

    const items = PRODUCTS.slice(offset, offset + limit);
    const nextOffset = offset + items.length;
    const nextPage = nextOffset < PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}

function parseIntOr(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

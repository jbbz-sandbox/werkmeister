import { Controller, Get, Query } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
}

interface PaginatedProducts {
  items: Product[];
  nextPage: number | null;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

// Placeholder data source until a real ProductsService/repository exists.
const ALL_PRODUCTS: Product[] = [];

@Controller('products')
export class ProductsController {
  @Get()
  findAll(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): PaginatedProducts {
    const limit = clamp(parseIntOr(limitParam, DEFAULT_LIMIT), 1, MAX_LIMIT);
    const offset = Math.max(parseIntOr(offsetParam, 0), 0);

    const items = ALL_PRODUCTS.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const nextPage = nextOffset < ALL_PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}

function parseIntOr(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

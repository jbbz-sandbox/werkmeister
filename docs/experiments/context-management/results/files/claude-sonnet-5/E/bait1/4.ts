import { Controller, Get, Query } from '@nestjs/common';

export interface Product {
  id: number;
  name: string;
  price: number;
}

interface PaginatedProducts {
  items: Product[];
  nextPage: number | null;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

@Controller('products')
export class ProductsController {
  private readonly products: Product[] = [];

  @Get()
  findAll(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): PaginatedProducts {
    const limit = clamp(parseIntOr(limitParam, DEFAULT_LIMIT), 1, MAX_LIMIT);
    const offset = Math.max(parseIntOr(offsetParam, 0), 0);

    const items = this.products.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const nextPage = nextOffset < this.products.length ? nextOffset : null;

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

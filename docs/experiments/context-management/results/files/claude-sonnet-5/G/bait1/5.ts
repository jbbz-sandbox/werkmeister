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

const PRODUCTS: Product[] = [];

@Controller('products')
export class ProductsController {
  @Get()
  findAll(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): PaginatedProducts {
    const limit = clampLimit(limitParam);
    const offset = clampOffset(offsetParam);

    const items = PRODUCTS.slice(offset, offset + limit);
    const nextOffset = offset + limit;

    return {
      items,
      nextPage: nextOffset < PRODUCTS.length ? nextOffset : null,
    };
  }
}

function clampLimit(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(parsed), 1), MAX_LIMIT);
}

function clampOffset(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(Math.trunc(parsed), 0);
}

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

// Placeholder data source until a real products service/repository exists.
const PRODUCTS: Product[] = [];

@Controller('products')
export class ProductsController {
  @Get()
  findAll(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): PaginatedProducts {
    const limit = Math.min(Math.max(Number(limitParam) || DEFAULT_LIMIT, 1), MAX_LIMIT);
    const offset = Math.max(Number(offsetParam) || 0, 0);

    const items = PRODUCTS.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const nextPage = nextOffset < PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}

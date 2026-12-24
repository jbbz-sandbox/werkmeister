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

// TODO: replace with a real data source once one exists.
const PRODUCTS: Product[] = [];

@Controller('products')
export class ProductsController {
  @Get()
  findAll(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): PaginatedProducts {
    const parsedLimit = Math.min(
      Math.max(parseInt(limit ?? '', 10) || DEFAULT_LIMIT, 1),
      MAX_LIMIT,
    );
    const parsedOffset = Math.max(parseInt(offset ?? '', 10) || 0, 0);

    const items = PRODUCTS.slice(parsedOffset, parsedOffset + parsedLimit);
    const nextOffset = parsedOffset + parsedLimit;

    return {
      items,
      nextPage: nextOffset < PRODUCTS.length ? nextOffset : null,
    };
  }
}

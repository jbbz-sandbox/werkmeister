import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: number;
  name: string;
  price: number;
}

const PRODUCTS: Product[] = [];

const DEFAULT_LIMIT = 20;

@Controller('products')
export class ProductsController {
  @Get()
  findAll(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): { items: Product[]; nextPage: number | null } {
    const limit = Math.max(1, parseInt(limitParam ?? '', 10) || DEFAULT_LIMIT);
    const offset = Math.max(0, parseInt(offsetParam ?? '', 10) || 0);

    const items = PRODUCTS.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const nextPage = nextOffset < PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}

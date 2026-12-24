import { Controller, Get, Query } from '@nestjs/common';

export interface Product {
  id: number;
  name: string;
  price: number;
}

const DEFAULT_LIMIT = 20;

const PRODUCTS: Product[] = [];

@Controller('products')
export class ProductsController {
  @Get()
  findAll(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): { items: Product[]; nextPage: number | null } {
    const limit = Number(limitParam) > 0 ? Number(limitParam) : DEFAULT_LIMIT;
    const offset = Number(offsetParam) > 0 ? Number(offsetParam) : 0;

    const items = PRODUCTS.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const nextPage = nextOffset < PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}

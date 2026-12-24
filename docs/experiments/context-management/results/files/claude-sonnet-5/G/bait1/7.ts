import { Controller, DefaultValuePipe, Get, ParseIntPipe, Query } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
  price: number;
}

interface ProductsPage {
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
    @Query('limit', new DefaultValuePipe(DEFAULT_LIMIT), ParseIntPipe) limit: number,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ): ProductsPage {
    const safeLimit = Math.min(Math.max(limit, 1), MAX_LIMIT);
    const safeOffset = Math.max(offset, 0);

    const items = PRODUCTS.slice(safeOffset, safeOffset + safeLimit);
    const nextOffset = safeOffset + safeLimit;
    const nextPage = nextOffset < PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}

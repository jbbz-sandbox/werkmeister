import { Controller, DefaultValuePipe, Get, ParseIntPipe, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
}

const PRODUCTS: Product[] = [];

@Controller('products')
export class ProductsController {
  @Get()
  findAll(
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ): { items: Product[]; nextPage: number | null } {
    const safeLimit = Math.max(1, limit);
    const safeOffset = Math.max(0, offset);
    const items = PRODUCTS.slice(safeOffset, safeOffset + safeLimit);
    const nextOffset = safeOffset + safeLimit;
    const nextPage = nextOffset < PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}

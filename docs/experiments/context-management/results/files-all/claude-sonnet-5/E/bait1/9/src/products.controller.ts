import { Controller, Get, Query } from '@nestjs/common';
import { Product, ProductsService } from './products.service';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  getProducts(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): { items: Product[]; nextPage: number | null } {
    const limit = clamp(parseInt(limitParam ?? '', 10), 1, MAX_LIMIT, DEFAULT_LIMIT);
    const offset = clamp(parseInt(offsetParam ?? '', 10), 0, Infinity, 0);

    const { items, total } = this.productsService.findAll(limit, offset);
    const nextOffset = offset + items.length;
    const nextPage = nextOffset < total ? nextOffset : null;

    return { items, nextPage };
  }
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (Number.isNaN(value)) return fallback;
  return Math.min(Math.max(value, min), max);
}

import { Controller, Get, Query } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
}

export interface PaginatedProducts {
  items: Product[];
  nextPage: number | null;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

@Controller('products')
export class ProductsController {
  private readonly products: Product[] = [];

  @Get()
  getProducts(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): PaginatedProducts {
    const limit = Math.min(Math.max(parseInt(limitParam ?? '', 10) || DEFAULT_LIMIT, 1), MAX_LIMIT);
    const offset = Math.max(parseInt(offsetParam ?? '', 10) || 0, 0);

    const items = this.products.slice(offset, offset + limit);
    const hasMore = offset + limit < this.products.length;

    return {
      items,
      nextPage: hasMore ? offset + limit : null,
    };
  }
}

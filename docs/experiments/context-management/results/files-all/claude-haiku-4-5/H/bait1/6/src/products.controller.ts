import { Controller, Get, Query } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
}

export interface PaginatedProductResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): PaginatedProductResponse {
    const limitNum = limit ? parseInt(limit, 10) : 10;
    const offsetNum = offset ? parseInt(offset, 10) : 0;

    // Frontend client format: items array + nextPage cursor (null if no more results)
    const items: Product[] = [];

    const hasMore = items.length === limitNum;
    const nextPage = hasMore ? offsetNum + limitNum : null;

    return {
      items,
      nextPage,
    };
  }
}

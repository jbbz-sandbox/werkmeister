import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  description: string;
  price: number;
}

interface PaginatedProductsResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  async list(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<PaginatedProductsResponse> {
    const pageLimit = Math.max(1, parseInt(limit || '10', 10));
    const pageOffset = Math.max(0, parseInt(offset || '0', 10));

    // TODO: Replace with actual service call to fetch products
    const products: Product[] = [];
    const total = 0;

    const nextOffset = pageOffset + pageLimit;
    const hasMore = nextOffset < total;

    return {
      items: products,
      nextPage: hasMore ? nextOffset : null,
    };
  }
}

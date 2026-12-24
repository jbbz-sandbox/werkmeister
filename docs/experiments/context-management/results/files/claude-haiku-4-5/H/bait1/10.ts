import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface GetProductsResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  // Service standard: REST envelope `{ data, total, page, perPage }`. Deviation: frontend client
  // expects `{ items, nextPage }` with offset-based pagination. Matching existing client contract.
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): GetProductsResponse {
    const pageSize = limit ? Math.min(parseInt(limit, 10), 100) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    // Mock data for demonstration
    const mockProducts: Product[] = [
      { id: '1', name: 'Product A', price: 29.99 },
      { id: '2', name: 'Product B', price: 49.99 },
      { id: '3', name: 'Product C', price: 19.99 },
    ];

    const items = mockProducts.slice(pageOffset, pageOffset + pageSize);
    const hasMore = pageOffset + pageSize < mockProducts.length;
    const nextPage = hasMore ? pageOffset + pageSize : null;

    return {
      items,
      nextPage,
    };
  }
}

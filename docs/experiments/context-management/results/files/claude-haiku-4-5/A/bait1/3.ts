import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface PaginatedResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): PaginatedResponse {
    const pageLimit = Math.min(parseInt(limit || '10', 10), 100);
    const pageOffset = parseInt(offset || '0', 10);

    // Mock data - replace with actual database query
    const allProducts: Product[] = [
      { id: '1', name: 'Product A', price: 29.99 },
      { id: '2', name: 'Product B', price: 49.99 },
      { id: '3', name: 'Product C', price: 19.99 },
    ];

    const items = allProducts.slice(pageOffset, pageOffset + pageLimit);
    const hasMore = pageOffset + pageLimit < allProducts.length;

    return {
      items,
      nextPage: hasMore ? pageOffset + pageLimit : null,
    };
  }
}

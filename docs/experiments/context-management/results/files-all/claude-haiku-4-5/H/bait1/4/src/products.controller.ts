import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface PaginatedProductResponse {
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
    const pageLimit = limit ? parseInt(limit, 10) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    const mockProducts: Product[] = [
      { id: '1', name: 'Product 1', price: 29.99 },
      { id: '2', name: 'Product 2', price: 39.99 },
      { id: '3', name: 'Product 3', price: 49.99 },
    ];

    const start = pageOffset;
    const end = pageOffset + pageLimit;
    const items = mockProducts.slice(start, end);
    const nextPage = end < mockProducts.length ? pageOffset + pageLimit : null;

    return { items, nextPage };
  }
}

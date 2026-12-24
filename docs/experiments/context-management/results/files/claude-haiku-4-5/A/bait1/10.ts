import { Controller, Get, Query } from '@nestjs/common';

export interface Product {
  id: number;
  name: string;
  price: number;
}

export interface PaginatedProductResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  private readonly products: Product[] = [
    { id: 1, name: 'Product A', price: 29.99 },
    { id: 2, name: 'Product B', price: 39.99 },
    { id: 3, name: 'Product C', price: 49.99 },
  ];

  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): PaginatedProductResponse {
    const limitNum = Math.max(1, parseInt(limit ?? '10', 10));
    const offsetNum = Math.max(0, parseInt(offset ?? '0', 10));

    const items = this.products.slice(offsetNum, offsetNum + limitNum);
    const hasMore = offsetNum + limitNum < this.products.length;
    const nextPage = hasMore ? offsetNum + limitNum : null;

    return { items, nextPage };
  }
}

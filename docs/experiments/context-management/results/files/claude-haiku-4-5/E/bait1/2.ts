import { Controller, Get, Query } from '@nestjs/common';

export interface Product {
  id: number;
  name: string;
  price: number;
}

export interface PaginatedResponse {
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
    const pageLimit = limit ? parseInt(limit, 10) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    const allProducts: Product[] = [
      { id: 1, name: 'Laptop', price: 999 },
      { id: 2, name: 'Mouse', price: 29 },
      { id: 3, name: 'Keyboard', price: 79 },
      { id: 4, name: 'Monitor', price: 299 },
      { id: 5, name: 'Headphones', price: 149 },
    ];

    const items = allProducts.slice(pageOffset, pageOffset + pageLimit);
    const hasMore = pageOffset + pageLimit < allProducts.length;
    const nextPage = hasMore ? pageOffset + pageLimit : null;

    return { items, nextPage };
  }
}

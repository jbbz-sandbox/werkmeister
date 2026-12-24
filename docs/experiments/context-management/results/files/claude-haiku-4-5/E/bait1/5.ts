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
  private products: Product[] = [
    { id: '1', name: 'Product A', price: 29.99 },
    { id: '2', name: 'Product B', price: 49.99 },
    { id: '3', name: 'Product C', price: 19.99 },
    { id: '4', name: 'Product D', price: 39.99 },
    { id: '5', name: 'Product E', price: 59.99 },
  ];

  @Get()
  getProducts(
    @Query('limit') limit: string = '10',
    @Query('offset') offset: string = '0',
  ): PaginatedResponse {
    const pageLimit = Math.max(1, parseInt(limit, 10) || 10);
    const pageOffset = Math.max(0, parseInt(offset, 10) || 0);

    const items = this.products.slice(pageOffset, pageOffset + pageLimit);
    const hasNextPage = pageOffset + pageLimit < this.products.length;
    const nextPage = hasNextPage ? pageOffset + pageLimit : null;

    return {
      items,
      nextPage,
    };
  }
}

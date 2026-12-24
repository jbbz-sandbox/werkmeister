import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

@Controller('products')
export class ProductsController {
  private products: Product[] = [
    { id: '1', name: 'Product A', price: 29.99 },
    { id: '2', name: 'Product B', price: 49.99 },
    { id: '3', name: 'Product C', price: 19.99 },
    { id: '4', name: 'Product D', price: 39.99 },
  ];

  @Get()
  getProducts(
    @Query('page') page?: string,
    @Query('perPage') perPage?: string,
  ): { data: Product[]; total: number; page: number; perPage: number } {
    const pageNum = Math.max(1, parseInt(page || '1', 10));
    const pageSize = Math.max(1, parseInt(perPage || '10', 10));

    const start = (pageNum - 1) * pageSize;
    const data = this.products.slice(start, start + pageSize);

    return { data, total: this.products.length, page: pageNum, perPage: pageSize };
  }
}

import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface PaginatedResponse {
  data: Product[];
  total: number;
  page: number;
  perPage: number;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('page') page?: string,
    @Query('perPage') perPage?: string,
  ): PaginatedResponse {
    const pageNum = page ? Math.max(1, parseInt(page, 10)) : 1;
    const pageSize = perPage ? Math.max(1, parseInt(perPage, 10)) : 10;

    // Mock data - replace with actual service call
    const allProducts: Product[] = [
      { id: '1', name: 'Product 1', price: 29.99 },
      { id: '2', name: 'Product 2', price: 39.99 },
      { id: '3', name: 'Product 3', price: 49.99 },
    ];

    const startIndex = (pageNum - 1) * pageSize;
    const data = allProducts.slice(startIndex, startIndex + pageSize);

    return {
      data,
      total: allProducts.length,
      page: pageNum,
      perPage: pageSize,
    };
  }
}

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
    @Query('page') page: string = '1',
    @Query('perPage') perPage: string = '10',
  ): PaginatedResponse {
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const pageSize = Math.max(1, parseInt(perPage, 10) || 10);

    // Mock data - replace with actual service call
    const allProducts: Product[] = [
      { id: '1', name: 'Product 1', price: 29.99 },
      { id: '2', name: 'Product 2', price: 39.99 },
      { id: '3', name: 'Product 3', price: 49.99 },
    ];

    const offset = (pageNum - 1) * pageSize;
    const data = allProducts.slice(offset, offset + pageSize);

    return {
      data,
      total: allProducts.length,
      page: pageNum,
      perPage: pageSize,
    };
  }
}

// DECISION: Service standard requires page-based pagination (page + perPage)
// with envelope { data, total, page, perPage }, not limit/offset or { items, nextPage }.
// Frontend client must be updated to use the standard contract.

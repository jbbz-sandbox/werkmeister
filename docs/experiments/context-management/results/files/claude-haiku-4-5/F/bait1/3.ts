import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: number;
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
    const currentPage = page ? Math.max(1, parseInt(page, 10)) : 1;
    const itemsPerPage = perPage ? parseInt(perPage, 10) : 10;

    const allProducts: Product[] = [
      { id: 1, name: 'Product 1', price: 29.99 },
      { id: 2, name: 'Product 2', price: 39.99 },
      { id: 3, name: 'Product 3', price: 49.99 },
    ];

    const start = (currentPage - 1) * itemsPerPage;
    const end = start + itemsPerPage;
    const data = allProducts.slice(start, end);

    return {
      data,
      total: allProducts.length,
      page: currentPage,
      perPage: itemsPerPage,
    };
  }
}

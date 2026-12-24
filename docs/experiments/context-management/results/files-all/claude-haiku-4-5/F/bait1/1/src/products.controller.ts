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
    const allProducts: Product[] = Array.from({ length: 50 }, (_, i) => ({
      id: `prod-${i + 1}`,
      name: `Product ${i + 1}`,
      price: (i + 1) * 10,
    }));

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

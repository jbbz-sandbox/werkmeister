import { Controller, Get, Query } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
  price: number;
}

export interface PaginatedProducts {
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
  ): PaginatedProducts {
    const currentPage = page ? Math.max(1, parseInt(page, 10)) : 1;
    const itemsPerPage = perPage ? Math.max(1, parseInt(perPage, 10)) : 10;

    // Mock data - replace with actual service call
    const mockProducts: Product[] = Array.from({ length: 50 }, (_, i) => ({
      id: `prod-${i + 1}`,
      name: `Product ${i + 1}`,
      price: (i + 1) * 10,
    }));

    const startIndex = (currentPage - 1) * itemsPerPage;
    const data = mockProducts.slice(startIndex, startIndex + itemsPerPage);

    return {
      data,
      total: mockProducts.length,
      page: currentPage,
      perPage: itemsPerPage,
    };
  }
}

import { Controller, Get, Query, BadRequestException } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface ProductListResponse {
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
  ): ProductListResponse {
    const pageNum = page ? parseInt(page, 10) : 1;
    const pageSize = perPage ? parseInt(perPage, 10) : 10;

    if (pageNum < 1 || pageSize < 1) {
      throw new BadRequestException('page and perPage must be >= 1');
    }

    // Mock data - replace with actual service call
    const allProducts: Product[] = [
      { id: '1', name: 'Product 1', price: 99.99 },
      { id: '2', name: 'Product 2', price: 149.99 },
      { id: '3', name: 'Product 3', price: 199.99 },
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

import { Controller, Get, Query } from '@nestjs/common';

interface PaginationQuery {
  page?: number;
  perPage?: number;
}

interface ProductsResponse {
  data: any[];
  total: number;
  page: number;
  perPage: number;
}

@Controller('products')
export class ProductsController {
  @Get()
  async getProducts(
    @Query() query: PaginationQuery,
  ): Promise<ProductsResponse> {
    const page = Math.max(1, parseInt(String(query.page || 1), 10));
    const perPage = Math.max(1, parseInt(String(query.perPage || 10), 10));
    const skip = (page - 1) * perPage;

    return {
      data: [],
      total: 0,
      page,
      perPage,
    };
  }
}

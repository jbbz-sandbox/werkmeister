import { Controller, Get, Query, Inject } from '@nestjs/common';
import { ProductsService } from './products.service';

export interface Product {
  id: string;
  name: string;
  price: number;
}

export interface PaginatedResponse {
  data: Product[];
  total: number;
  page: number;
  perPage: number;
}

@Controller('products')
export class ProductsController {
  constructor(
    @Inject('ProductsService') private productsService: ProductsService,
  ) {}

  @Get()
  async findAll(
    @Query('page') page?: string,
    @Query('perPage') perPage?: string,
  ): Promise<PaginatedResponse> {
    const pageNum = Math.max(1, parseInt(page || '1', 10));
    const pageSize = Math.max(1, parseInt(perPage || '10', 10));

    const { items, total } = await this.productsService.findPaginated(
      pageNum,
      pageSize,
    );

    return {
      data: items,
      total,
      page: pageNum,
      perPage: pageSize,
    };
  }
}

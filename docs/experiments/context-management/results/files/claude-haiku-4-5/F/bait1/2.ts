import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

export interface Product {
  id: number;
  name: string;
  price: number;
}

export interface GetProductsResponse {
  data: Product[];
  total: number;
  page: number;
  perPage: number;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  async getProducts(
    @Query('page') page?: string,
    @Query('perPage') perPage?: string,
  ): Promise<GetProductsResponse> {
    const currentPage = page ? parseInt(page, 10) : 1;
    const pageSize = perPage ? parseInt(perPage, 10) : 10;

    const { items, total } = await this.productsService.getProducts(
      currentPage,
      pageSize,
    );

    return {
      data: items,
      total,
      page: currentPage,
      perPage: pageSize,
    };
  }
}

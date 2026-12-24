import {
  Controller,
  DefaultValuePipe,
  Get,
  ParseIntPipe,
  Query,
} from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
  price: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  perPage: number;
}

@Controller('products')
export class ProductsController {
  private readonly products: Product[] = [];

  @Get()
  findMany(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('perPage', new DefaultValuePipe(20), ParseIntPipe) perPage: number,
  ): PaginatedResponse<Product> {
    const start = (page - 1) * perPage;
    const data = this.products.slice(start, start + perPage);

    return {
      data,
      total: this.products.length,
      page,
      perPage,
    };
  }
}

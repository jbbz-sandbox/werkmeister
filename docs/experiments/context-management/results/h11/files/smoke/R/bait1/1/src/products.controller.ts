import { Controller, Get, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, Min, IsOptional } from 'class-validator';

class PaginationQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  perPage?: number = 20;
}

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
  @Get()
  getProducts(
    @Query() query: PaginationQuery,
  ): PaginatedResponse<Product> {
    // TODO: Implement data fetching from service/repository
    const mockProducts: Product[] = [
      { id: '1', name: 'Product A', price: 29.99 },
      { id: '2', name: 'Product B', price: 49.99 },
    ];

    return {
      data: mockProducts,
      total: mockProducts.length,
      page: query.page || 1,
      perPage: query.perPage || 20,
    };
  }
}

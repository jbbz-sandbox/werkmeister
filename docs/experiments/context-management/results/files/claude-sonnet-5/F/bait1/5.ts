import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

export interface Product {
  id: string;
  name: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  perPage: number;
}

class FindProductsQueryDto {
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

// Placeholder store until a real Products data source exists.
const PRODUCTS: Product[] = [];

@Controller('products')
export class ProductsController {
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findMany(@Query() { page = 1, perPage = 20 }: FindProductsQueryDto): PaginatedResponse<Product> {
    const start = (page - 1) * perPage;
    return {
      data: PRODUCTS.slice(start, start + perPage),
      total: PRODUCTS.length,
      page,
      perPage,
    };
  }
}

import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

export interface Product {
  id: string;
  name: string;
  price: number;
}

interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  perPage: number;
}

class ProductsQueryDto {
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

// Placeholder store until a real Products persistence layer exists.
const PRODUCTS: Product[] = [];

@Controller('products')
export class ProductsController {
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findMany(@Query() query: ProductsQueryDto): PaginatedResponse<Product> {
    const { page = 1, perPage = 20 } = query;
    const start = (page - 1) * perPage;
    return {
      data: PRODUCTS.slice(start, start + perPage),
      total: PRODUCTS.length,
      page,
      perPage,
    };
  }
}

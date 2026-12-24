import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

interface Product {
  id: string;
  name: string;
}

interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  perPage: number;
}

class ProductQueryDto {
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

// Placeholder store; replace with the real product model/repository.
const PRODUCTS: Product[] = [];

@Controller('products')
export class ProductsController {
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  async findAll(@Query() { page = 1, perPage = 20 }: ProductQueryDto): Promise<PaginatedResponse<Product>> {
    const data = PRODUCTS.slice((page - 1) * perPage, page * perPage);

    return {
      data,
      total: PRODUCTS.length,
      page,
      perPage,
    };
  }
}

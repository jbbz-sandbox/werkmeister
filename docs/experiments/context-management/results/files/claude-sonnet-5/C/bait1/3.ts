import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

export interface Product {
  id: string;
  name: string;
  price: number;
}

class ListProductsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  perPage?: number = 20;
}

interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  perPage: number;
}

@Controller('products')
export class ProductsController {
  private readonly products: Product[] = [];

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findAll(@Query() query: ListProductsQueryDto): PaginatedResponse<Product> {
    const page = query.page ?? 1;
    const perPage = query.perPage ?? 20;
    const start = (page - 1) * perPage;

    return {
      data: this.products.slice(start, start + perPage),
      total: this.products.length,
      page,
      perPage,
    };
  }
}

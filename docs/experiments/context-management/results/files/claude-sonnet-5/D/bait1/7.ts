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
  perPage?: number = 20;
}

@Controller('products')
export class ProductsController {
  // Placeholder store until a ProductsService/data layer exists.
  private readonly products: Product[] = [];

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findMany(@Query() query: ListProductsQueryDto): PaginatedResponse<Product> {
    const { page = 1, perPage = 20 } = query;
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

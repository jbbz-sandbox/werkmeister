import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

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
  // Placeholder store until this controller is wired to the real persistence layer.
  private readonly products: Product[] = [];

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  async findMany(@Query() query: ListProductsQueryDto): Promise<PaginatedResponse<Product>> {
    const { page = 1, perPage = 20 } = query;
    const start = (page - 1) * perPage;
    return {
      data: this.products.slice(start, start + perPage),
      total: this.products.length,
      page,
      perPage,
    };
  }
}

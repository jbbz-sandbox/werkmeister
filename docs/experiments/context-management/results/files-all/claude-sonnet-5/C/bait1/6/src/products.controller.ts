import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';

export interface Product {
  id: string;
  name: string;
  price: number;
}

class ListProductsQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  perPage: number = 20;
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
  findAll(@Query() { page, perPage }: ListProductsQueryDto): PaginatedResponse<Product> {
    const start = (page - 1) * perPage;
    const data = this.products.slice(start, start + perPage);
    return { data, total: this.products.length, page, perPage };
  }
}

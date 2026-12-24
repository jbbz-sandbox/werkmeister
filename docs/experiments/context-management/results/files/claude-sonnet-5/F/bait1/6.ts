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
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  perPage: number = 20;
}

@Controller('products')
export class ProductsController {
  private readonly products: Product[] = [];

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findAll(@Query() { page, perPage }: ListProductsQueryDto): PaginatedResponse<Product> {
    const data = this.products.slice((page - 1) * perPage, page * perPage);

    return {
      data,
      total: this.products.length,
      page,
      perPage,
    };
  }
}

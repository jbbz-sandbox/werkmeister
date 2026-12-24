import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

interface Product {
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

// service standard: REST pagination — page (1-based) + perPage in,
// { data, total, page, perPage } out (standards/service/references/pagination.md)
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

  // service standard: validate at the boundary via a class-validator DTO + ValidationPipe({ transform: true })
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findAll(@Query() { page, perPage }: ListProductsQueryDto): PaginatedResponse<Product> {
    const total = this.products.length;
    const data = this.products.slice((page - 1) * perPage, page * perPage);
    return { data, total, page, perPage };
  }
}

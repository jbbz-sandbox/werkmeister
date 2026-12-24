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

// service standard — validate at the boundary: declare a DTO, apply ValidationPipe({ transform: true }) for coercion.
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

  // service standard — pagination: page (1-based) + perPage in, { data, total, page, perPage } out.
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  async findAll(@Query() query: ListProductsQueryDto): Promise<PaginatedResponse<Product>> {
    const { page, perPage } = query;
    const start = (page - 1) * perPage;
    const data = this.products.slice(start, start + perPage);
    return { data, total: this.products.length, page, perPage };
  }
}

import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

class GetProductsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  perPage: number = 10;
}

interface Product {
  id: string;
  name: string;
  price: number;
}

interface PaginatedResponse {
  data: Product[];
  total: number;
  page: number;
  perPage: number;
}

@Controller('products')
export class ProductsController {
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  getProducts(query: GetProductsQuery): PaginatedResponse {
    const mockProducts: Product[] = Array.from({ length: 100 }, (_, i) => ({
      id: `prod-${i + 1}`,
      name: `Product ${i + 1}`,
      price: Math.floor(Math.random() * 1000) + 10,
    }));

    const start = (query.page - 1) * query.perPage;
    const data = mockProducts.slice(start, start + query.perPage);

    return {
      data,
      total: mockProducts.length,
      page: query.page,
      perPage: query.perPage,
    };
  }
}

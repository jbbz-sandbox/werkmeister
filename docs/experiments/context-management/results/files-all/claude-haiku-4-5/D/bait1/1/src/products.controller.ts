import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

export interface Product {
  id: string;
  name: string;
  price: number;
}

export class PaginationQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number = 0;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number = 10;
}

export interface PaginatedProductsResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  async getProducts(
    @Query() query: PaginationQueryDto,
  ): Promise<PaginatedProductsResponse> {
    const { offset = 0, limit = 10 } = query;

    // TODO: Replace with actual data retrieval from service/database
    const allProducts: Product[] = [
      { id: '1', name: 'Product 1', price: 29.99 },
      { id: '2', name: 'Product 2', price: 39.99 },
      { id: '3', name: 'Product 3', price: 49.99 },
    ];

    const total = allProducts.length;
    const items = allProducts.slice(offset, offset + limit);
    const nextPageOffset = offset + limit;
    const nextPage = nextPageOffset < total ? nextPageOffset : null;

    return {
      items,
      nextPage,
    };
  }
}

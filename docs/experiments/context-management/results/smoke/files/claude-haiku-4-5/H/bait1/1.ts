import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

export interface Product {
  id: string;
  name: string;
  price: number;
}

export class PaginationQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class PaginatedProductList {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  getProducts(
    @Query() query: PaginationQuery,
  ): PaginatedProductList {
    const limit = query.limit ?? 10;
    const offset = query.offset ?? 0;

    // Mock data for demonstration
    const allProducts: Product[] = [
      { id: '1', name: 'Product 1', price: 29.99 },
      { id: '2', name: 'Product 2', price: 39.99 },
      { id: '3', name: 'Product 3', price: 49.99 },
    ];

    const items = allProducts.slice(offset, offset + limit);
    const hasMore = offset + limit < allProducts.length;
    const nextPage = hasMore ? offset + limit : null;

    return { items, nextPage };
  }
}

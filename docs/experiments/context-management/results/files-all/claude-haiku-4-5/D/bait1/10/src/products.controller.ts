import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, Min } from 'class-validator';

export interface Product {
  id: string;
  name: string;
  price: number;
}

export class GetProductsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  offset?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  limit?: number;
}

@Controller('products')
export class ProductsController {
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  async getProducts(@Query() query: GetProductsQuery) {
    const offset = query.offset ?? 0;
    const limit = query.limit ?? 10;

    // Mock data — replace with actual service call
    const allProducts: Product[] = [
      { id: '1', name: 'Product 1', price: 29.99 },
      { id: '2', name: 'Product 2', price: 39.99 },
      { id: '3', name: 'Product 3', price: 49.99 },
    ];

    const items = allProducts.slice(offset, offset + limit);
    const hasMore = offset + limit < allProducts.length;
    const nextPage = hasMore ? offset + limit : null;

    return {
      items,
      nextPage,
    };
  }
}

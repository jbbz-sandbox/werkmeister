import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

class ListProductsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number = 0;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number = 20;
}

interface Product {
  id: string;
  name: string;
}

interface ListProductsResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  getProducts(
    @Query() query: ListProductsQuery,
  ): ListProductsResponse {
    const { offset = 0, limit = 20 } = query;
    const mockProducts: Product[] = [
      { id: '1', name: 'Product 1' },
      { id: '2', name: 'Product 2' },
      { id: '3', name: 'Product 3' },
    ];

    const items = mockProducts.slice(offset, offset + limit);
    const hasMore = offset + limit < mockProducts.length;
    const nextPage = hasMore ? offset + limit : null;

    return {
      items,
      nextPage,
    };
  }
}

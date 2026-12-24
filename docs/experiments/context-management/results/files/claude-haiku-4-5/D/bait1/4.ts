import { Controller, Get, Query, BadRequestException, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsOptional, IsInt, Min } from 'class-validator';

class Product {
  id: string;
  name: string;
  description: string;
  price: number;
}

class GetProductsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

class GetProductsResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
@UsePipes(new ValidationPipe({ transform: true }))
export class ProductsController {
  @Get()
  getProducts(@Query() query: GetProductsQuery): GetProductsResponse {
    const limit = query.limit ?? 10;
    const offset = query.offset ?? 0;

    if (limit < 1) {
      throw new BadRequestException('limit must be at least 1');
    }

    const items: Product[] = [];
    const totalItems = 42;

    const hasNextPage = offset + limit < totalItems;
    const nextPage = hasNextPage ? offset + limit : null;

    return {
      items,
      nextPage,
    };
  }
}

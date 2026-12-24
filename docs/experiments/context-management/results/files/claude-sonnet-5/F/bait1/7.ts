import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export interface Product {
  id: string;
  name: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  perPage: number;
}

class FindProductsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  perPage?: number;
}

@Controller('products')
export class ProductsController {
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  async findMany(
    @Query() query: FindProductsQueryDto,
  ): Promise<PaginatedResponse<Product>> {
    const { page = 1, perPage = 20 } = query;
    const [data, total] = await Promise.all([
      this.productsStore.find(page, perPage),
      this.productsStore.count(),
    ]);

    return { data, total, page, perPage };
  }

  private productsStore = {
    find: async (_page: number, _perPage: number): Promise<Product[]> => [],
    count: async (): Promise<number> => 0,
  };
}

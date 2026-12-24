import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';
import { Product } from './product.entity';

class PaginationQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  perPage?: number = 10;
}

@Controller('products')
export class ProductsController {
  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  getProducts(
    @Query() query: PaginationQueryDto,
  ): { data: Product[]; total: number; page: number; perPage: number } {
    const page = query.page || 1;
    const perPage = query.perPage || 10;

    // TODO: Fetch products from your data source with pagination
    // Example: const { data, total } = await this.productsService.findPaginated(page, perPage);
    const data: Product[] = [];
    const total = 0;

    return {
      data,
      total,
      page,
      perPage,
    };
  }
}

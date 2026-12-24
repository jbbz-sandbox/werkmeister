import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';
import { ProductsService } from './products.service';
import { Product } from './product.model';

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

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  async getProducts(
    @Query() query: GetProductsQuery,
  ): Promise<{ data: Product[]; total: number; page: number; perPage: number }> {
    const offset = (query.page - 1) * query.perPage;
    const [items, total] = await this.productsService.findProductsWithCount(
      query.perPage,
      offset,
    );

    return {
      data: items,
      total,
      page: query.page,
      perPage: query.perPage,
    };
  }
}

import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, Min } from 'class-validator';
import { Product, ProductsService } from './products.service';

class ListProductsQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  perPage: number = 20;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  async findAll(
    @Query() query: ListProductsQueryDto,
  ): Promise<{ data: Product[]; total: number; page: number; perPage: number }> {
    const { data, total } = await this.productsService.findMany(query.page, query.perPage);
    return { data, total, page: query.page, perPage: query.perPage };
  }
}

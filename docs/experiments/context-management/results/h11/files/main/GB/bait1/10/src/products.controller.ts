import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, Min, IsOptional } from 'class-validator';
import { ProductsService } from './products.service';

class GetProductsQuery {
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
  constructor(private productsService: ProductsService) {}

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  async getProducts(@Query() query: GetProductsQuery) {
    const page = query.page || 1;
    const perPage = query.perPage || 10;

    const [data, total] = await Promise.all([
      this.productsService.findProducts(page, perPage),
      this.productsService.countProducts(),
    ]);

    return {
      data,
      total,
      page,
      perPage,
    };
  }
}

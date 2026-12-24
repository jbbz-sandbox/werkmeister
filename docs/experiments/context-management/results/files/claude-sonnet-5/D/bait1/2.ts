import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { Product } from './product.entity';
import { PaginatedResponse } from './pagination.types';
import { ProductsService } from './products.service';

class ListProductsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  perPage?: number = 20;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findMany(
    @Query() { page, perPage }: ListProductsQueryDto,
  ): Promise<PaginatedResponse<Product>> {
    return this.productsService.findMany({ page, perPage });
  }
}

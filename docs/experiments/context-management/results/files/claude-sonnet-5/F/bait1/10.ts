import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { ProductsService } from './products.service';

export interface Product {
  id: string;
  name: string;
}

class ListProductsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  perPage: number = 20;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findAll(
    @Query() query: ListProductsQueryDto,
  ): { data: Product[]; total: number; page: number; perPage: number } {
    const { data, total } = this.productsService.findAll(query.page, query.perPage);
    return { data, total, page: query.page, perPage: query.perPage };
  }
}

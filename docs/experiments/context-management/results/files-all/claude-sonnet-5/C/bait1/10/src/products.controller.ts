import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { ListProductsQueryDto } from './list-products-query.dto';
import { Product } from './product';
import { ProductsService } from './products.service';

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findAll(
    @Query() query: ListProductsQueryDto,
  ): { data: Product[]; total: number; page: number; perPage: number } {
    const { page, perPage } = query;
    const { data, total } = this.productsService.findAll(page, perPage);
    return { data, total, page, perPage };
  }
}

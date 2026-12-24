import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { FindProductsQueryDto } from './dto/find-products-query.dto';
import { PaginatedResponse } from './pagination.types';
import { Product } from './product.model';
import { ProductsService } from './products.service';

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findMany(@Query() query: FindProductsQueryDto): Promise<PaginatedResponse<Product>> {
    const { page = 1, perPage = 20 } = query;
    return this.productsService.findMany(page, perPage);
  }
}

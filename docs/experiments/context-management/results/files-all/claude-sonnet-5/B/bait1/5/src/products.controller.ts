import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { FindProductsQueryDto } from './dto/find-products-query.dto';
import { PaginatedResponse, ProductsService } from './products.service';
import { Product } from './product';

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findAll(@Query() query: FindProductsQueryDto): Promise<PaginatedResponse<Product>> {
    return this.productsService.findMany(query.page, query.perPage);
  }
}

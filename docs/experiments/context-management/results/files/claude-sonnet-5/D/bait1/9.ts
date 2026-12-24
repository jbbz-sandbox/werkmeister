import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { ListProductsQueryDto } from './dto/list-products-query.dto';
import { PaginatedResponse, Product } from './product.interface';
import { ProductsService } from './products.service';

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findAll(@Query() query: ListProductsQueryDto): Promise<PaginatedResponse<Product>> {
    return this.productsService.findMany(query.page, query.perPage);
  }
}

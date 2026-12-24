import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { ProductsQueryDto } from './dto/products-query.dto';
import { PaginatedResponse, Product } from './product.model';
import { ProductsService } from './products.service';

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  async findMany(@Query() query: ProductsQueryDto): Promise<PaginatedResponse<Product>> {
    return this.productsService.findMany(query);
  }
}

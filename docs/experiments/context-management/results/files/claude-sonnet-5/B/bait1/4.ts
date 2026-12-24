import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { ProductsService } from './products.service';
import { ProductsQueryDto } from './dto/products-query.dto';
import { PaginatedResponse } from './paginated-response.interface';
import { Product } from './product.interface';

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findMany(@Query() query: ProductsQueryDto): Promise<PaginatedResponse<Product>> {
    const { page = 1, perPage = 20 } = query;
    return this.productsService.findMany(page, perPage);
  }
}

import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { PaginationQueryDto } from './dto/pagination-query.dto';
import { ProductsService } from './products.service';

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @UsePipes(new ValidationPipe({ transform: true }))
  findMany(@Query() query: PaginationQueryDto) {
    return this.productsService.findMany(query);
  }
}

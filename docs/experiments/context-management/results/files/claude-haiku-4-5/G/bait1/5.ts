import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';
import { Product } from './product.model';

interface PaginatedProducts {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  async getProducts(
    @Query('limit') limit: string = '10',
    @Query('offset') offset: string = '0',
  ): Promise<PaginatedProducts> {
    const parsedLimit = Math.max(1, parseInt(limit, 10) || 10);
    const parsedOffset = Math.max(0, parseInt(offset, 10) || 0);

    const items = await this.productsService.findProducts(parsedLimit, parsedOffset);
    const total = await this.productsService.count();

    const nextPage = parsedOffset + parsedLimit < total ? parsedOffset + parsedLimit : null;

    return {
      items,
      nextPage,
    };
  }
}

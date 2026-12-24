import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

interface PaginatedProducts {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  async list(
    @Query('limit') limit: string = '10',
    @Query('offset') offset: string = '0',
  ): Promise<PaginatedProducts> {
    const parsedLimit = Math.max(1, parseInt(limit, 10) || 10);
    const parsedOffset = Math.max(0, parseInt(offset, 10) || 0);

    const products = await this.productsService.findPaginated(
      parsedOffset,
      parsedLimit,
    );

    return {
      items: products.items,
      nextPage: products.hasMore ? parsedOffset + parsedLimit : null,
    };
  }
}

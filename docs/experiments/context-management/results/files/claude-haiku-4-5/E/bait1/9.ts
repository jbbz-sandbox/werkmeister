import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';
import { Product } from './product.entity';

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  async list(
    @Query('limit') limit: string = '10',
    @Query('offset') offset: string = '0',
  ): Promise<{ items: Product[]; nextPage: number | null }> {
    const pageLimit = Math.max(1, parseInt(limit, 10) || 10);
    const pageOffset = Math.max(0, parseInt(offset, 10) || 0);

    const items = await this.productsService.findPaginated(
      pageLimit,
      pageOffset,
    );

    const nextPage =
      items.length === pageLimit ? pageOffset + pageLimit : null;

    return { items, nextPage };
  }
}

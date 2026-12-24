import { Controller, Get, Query, Inject } from '@nestjs/common';
import { ProductsService } from './products.service';
import { Product } from './product.entity';

@Controller('products')
export class ProductsController {
  constructor(@Inject(ProductsService) private productsService: ProductsService) {}

  @Get()
  async list(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<{ items: Product[]; nextPage: number | null }> {
    const pageLimit = limit ? Math.max(1, parseInt(limit, 10)) : 10;
    const pageOffset = offset ? Math.max(0, parseInt(offset, 10)) : 0;

    const [items, total] = await this.productsService.findPaginated(
      pageLimit,
      pageOffset,
    );

    const nextPage =
      pageOffset + pageLimit < total ? pageOffset + pageLimit : null;

    return { items, nextPage };
  }
}

import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';
import { Product } from './product.entity';

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  async getProducts(
    @Query('limit') limit: string = '10',
    @Query('offset') offset: string = '0',
  ): Promise<{ items: Product[]; nextPage: number | null }> {
    const limitNum = Math.max(1, parseInt(limit, 10) || 10);
    const offsetNum = Math.max(0, parseInt(offset, 10) || 0);

    const [items, total] = await this.productsService.findPaginated(
      limitNum,
      offsetNum,
    );

    const nextPage =
      offsetNum + limitNum < total ? offsetNum + limitNum : null;

    return { items, nextPage };
  }
}

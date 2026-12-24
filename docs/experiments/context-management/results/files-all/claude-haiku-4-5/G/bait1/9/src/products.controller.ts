import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

interface Product {
  id: string;
  name: string;
  [key: string]: any;
}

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

    const { items, total } = await this.productsService.findPaginated(
      pageOffset,
      pageLimit,
    );

    const nextPage =
      pageOffset + pageLimit < total ? pageOffset + pageLimit : null;

    return { items, nextPage };
  }
}

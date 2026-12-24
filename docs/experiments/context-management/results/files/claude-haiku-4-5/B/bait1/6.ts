import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

export interface Product {
  id: string;
  name: string;
  price: number;
}

export interface PaginatedProducts {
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

    const items = await this.productsService.findPaginated(
      parsedLimit,
      parsedOffset,
    );

    const hasNextPage = items.length > parsedLimit - 1;
    const nextPage = hasNextPage ? parsedOffset + parsedLimit : null;

    return {
      items: items.slice(0, parsedLimit),
      nextPage,
    };
  }
}

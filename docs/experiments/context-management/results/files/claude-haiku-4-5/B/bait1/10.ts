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
  async getProducts(
    @Query('limit') limit: string = '10',
    @Query('offset') offset: string = '0',
  ): Promise<PaginatedProducts> {
    const parsedLimit = Math.max(1, parseInt(limit, 10) || 10);
    const parsedOffset = Math.max(0, parseInt(offset, 10) || 0);

    const items = await this.productsService.findAll(parsedLimit, parsedOffset);
    const totalCount = await this.productsService.count();

    const nextOffset = parsedOffset + parsedLimit;
    const nextPage = nextOffset < totalCount ? nextOffset : null;

    return { items, nextPage };
  }
}

import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

export interface Product {
  id: string;
  name: string;
  price: number;
  description?: string;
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
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<PaginatedProducts> {
    const parsedLimit = limit ? Math.max(1, parseInt(limit, 10)) : 10;
    const parsedOffset = offset ? Math.max(0, parseInt(offset, 10)) : 0;

    const { items, total } = await this.productsService.getProducts(
      parsedLimit,
      parsedOffset,
    );

    const nextPage =
      parsedOffset + parsedLimit < total ? parsedOffset + parsedLimit : null;

    return {
      items,
      nextPage,
    };
  }
}

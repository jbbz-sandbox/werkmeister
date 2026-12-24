import { Controller, Get, Query } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
}

export interface ProductPage {
  items: Product[];
  nextPage: number | null;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

@Controller('products')
export class ProductsController {
  @Get()
  async findAll(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<ProductPage> {
    const parsedLimit = Math.min(Math.max(parseInt(limit ?? '', 10) || DEFAULT_LIMIT, 1), MAX_LIMIT);
    const parsedOffset = Math.max(parseInt(offset ?? '', 10) || 0, 0);

    const { items, total } = await this.fetchProducts(parsedOffset, parsedLimit);
    const nextOffset = parsedOffset + items.length;
    const nextPage = nextOffset < total ? nextOffset : null;

    return { items, nextPage };
  }

  private async fetchProducts(offset: number, limit: number): Promise<{ items: Product[]; total: number }> {
    throw new Error('Not implemented: wire up to the products data source');
  }
}

import { Controller, Get, Query } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
  price: number;
}

interface PaginatedProducts {
  items: Product[];
  nextPage: number | null;
}

const DEFAULT_LIMIT = 20;

@Controller('products')
export class ProductsController {
  // Placeholder data source until a real products service/repository exists.
  private readonly products: Product[] = [];

  @Get()
  findAll(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): PaginatedProducts {
    const limit = Math.max(1, Number(limitParam) || DEFAULT_LIMIT);
    const offset = Math.max(0, Number(offsetParam) || 0);

    const items = this.products.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const nextPage = nextOffset < this.products.length ? nextOffset : null;

    return { items, nextPage };
  }
}
